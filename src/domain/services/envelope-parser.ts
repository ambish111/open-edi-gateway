/**
 * Generic interchange / functional group / transaction set nesting.
 *
 * The envelope is the one part of X12 that is the same for every transaction
 * set, so it is the one part this engine knows structurally. Even so, the tags
 * and control-number positions are supplied as a spec rather than hard-coded,
 * so a different envelope convention needs no code change.
 */

import type {
  EnvelopeNode,
  FunctionalGroupNode,
  InterchangeNode,
  RawSegment,
  TransactionSetNode,
} from '../entities/ast';
import { createParseError, type ParseError } from '../errors/parse-error';
import { elementValue, tokenize } from './tokenizer';

/** Where an envelope level's identifying values live within its header. */
export interface EnvelopeLevelSpec {
  readonly headerTag: string;
  readonly trailerTag: string;
  /** 1-based element position of the control number in the header. */
  readonly controlNumberPosition: number;
  /** 1-based element position of the control number in the trailer. */
  readonly trailerControlNumberPosition: number;
  /** 1-based element position of the trailer's "number of children" count. */
  readonly trailerCountPosition: number;
}

export interface EnvelopeSpec {
  readonly interchange: EnvelopeLevelSpec & {
    readonly senderPosition: number;
    readonly receiverPosition: number;
  };
  readonly group: EnvelopeLevelSpec & { readonly functionalCodePosition: number };
  readonly transaction: EnvelopeLevelSpec & { readonly codePosition: number };
}

/** The standard X12 envelope. */
export const X12_ENVELOPE: EnvelopeSpec = {
  interchange: {
    headerTag: 'ISA',
    trailerTag: 'IEA',
    controlNumberPosition: 13,
    trailerControlNumberPosition: 2,
    trailerCountPosition: 1,
    senderPosition: 6,
    receiverPosition: 8,
  },
  group: {
    headerTag: 'GS',
    trailerTag: 'GE',
    controlNumberPosition: 6,
    trailerControlNumberPosition: 2,
    trailerCountPosition: 1,
    functionalCodePosition: 1,
  },
  transaction: {
    headerTag: 'ST',
    trailerTag: 'SE',
    codePosition: 1,
    controlNumberPosition: 2,
    trailerControlNumberPosition: 2,
    trailerCountPosition: 1,
  },
};

export interface ParseEnvelopeResult {
  readonly envelope: EnvelopeNode;
  readonly errors: readonly ParseError[];
}

interface Cursor {
  readonly segments: readonly RawSegment[];
  index: number;
}

function peek(cursor: Cursor): RawSegment | undefined {
  return cursor.segments[cursor.index];
}

/**
 * Parses raw EDI text into the envelope hierarchy.
 *
 * Tolerant by design: a missing trailer, a control-number mismatch or a count
 * mismatch produces an error entry and parsing continues, because downstream
 * consumers usually still want the transaction sets.
 */
export function parseEnvelope(
  input: string,
  spec: EnvelopeSpec = X12_ENVELOPE,
): ParseEnvelopeResult {
  const tokenized = tokenize(input, { headerTag: spec.interchange.headerTag });
  const errors: ParseError[] = [...tokenized.errors];
  const cursor: Cursor = { segments: tokenized.segments, index: 0 };
  const interchanges: InterchangeNode[] = [];

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag === spec.interchange.headerTag) {
      interchanges.push(readInterchange(cursor, spec, errors));
      continue;
    }
    if (segment.tag === spec.group.headerTag) {
      // A group outside any interchange: accept it under a synthetic interchange
      // so partners who strip the outer envelope still parse.
      errors.push(
        createParseError(
          'envelope',
          `Found "${spec.group.headerTag}" outside any "${spec.interchange.headerTag}".`,
          { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
        ),
      );
      interchanges.push(readOrphanInterchange(cursor, spec, errors));
      continue;
    }
    if (segment.tag === spec.transaction.headerTag) {
      errors.push(
        createParseError(
          'envelope',
          `Found "${spec.transaction.headerTag}" outside any "${spec.group.headerTag}".`,
          { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
        ),
      );
      interchanges.push(readOrphanInterchange(cursor, spec, errors));
      continue;
    }

    errors.push(
      createParseError('envelope', `Segment "${segment.tag}" is outside any envelope.`, {
        segmentTag: segment.tag,
        segmentIndex: segment.index,
        line: segment.line,
      }),
    );
    cursor.index += 1;
  }

  if (interchanges.length === 0 && tokenized.segments.length > 0 && errors.length === 0) {
    errors.push(
      createParseError('envelope', `No "${spec.interchange.headerTag}" segment found.`),
    );
  }

  return {
    envelope: { delimiters: tokenized.delimiters, interchanges },
    errors,
  };
}

function readInterchange(
  cursor: Cursor,
  spec: EnvelopeSpec,
  errors: ParseError[],
): InterchangeNode {
  const header = cursor.segments[cursor.index]!;
  cursor.index += 1;

  const groups: FunctionalGroupNode[] = [];
  let trailer: RawSegment | undefined;

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag === spec.interchange.trailerTag) {
      trailer = segment;
      cursor.index += 1;
      break;
    }
    if (segment.tag === spec.interchange.headerTag) break; // next interchange
    if (segment.tag === spec.group.headerTag) {
      groups.push(readGroup(cursor, spec, errors));
      continue;
    }
    if (segment.tag === spec.transaction.headerTag) {
      errors.push(
        createParseError(
          'envelope',
          `Found "${spec.transaction.headerTag}" outside any "${spec.group.headerTag}".`,
          { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
        ),
      );
      groups.push(readOrphanGroup(cursor, spec, errors));
      continue;
    }
    errors.push(
      createParseError(
        'envelope',
        `Segment "${segment.tag}" is between envelopes and belongs to no group.`,
        { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
      ),
    );
    cursor.index += 1;
  }

  const controlNumber = elementValue(header, spec.interchange.controlNumberPosition);
  if (!trailer) {
    errors.push(
      createParseError(
        'envelope',
        `Interchange ${controlNumber || '(no control number)'} has no "${spec.interchange.trailerTag}" trailer.`,
        { segmentTag: header.tag, segmentIndex: header.index, line: header.line },
      ),
    );
  } else {
    checkTrailer(header, trailer, groups.length, spec.interchange, controlNumber, errors);
  }

  return {
    controlNumber,
    senderId: elementValue(header, spec.interchange.senderPosition).trim(),
    receiverId: elementValue(header, spec.interchange.receiverPosition).trim(),
    header,
    groups,
    ...(trailer ? { trailer } : {}),
  };
}

/** An interchange we synthesise when the outer envelope is missing entirely. */
function readOrphanInterchange(
  cursor: Cursor,
  spec: EnvelopeSpec,
  errors: ParseError[],
): InterchangeNode {
  const first = cursor.segments[cursor.index]!;
  const groups: FunctionalGroupNode[] = [];

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag === spec.interchange.headerTag) break;
    if (segment.tag === spec.group.headerTag) {
      groups.push(readGroup(cursor, spec, errors));
      continue;
    }
    if (segment.tag === spec.transaction.headerTag) {
      groups.push(readOrphanGroup(cursor, spec, errors));
      continue;
    }
    cursor.index += 1;
  }

  return { controlNumber: '', senderId: '', receiverId: '', header: first, groups };
}

function readGroup(
  cursor: Cursor,
  spec: EnvelopeSpec,
  errors: ParseError[],
): FunctionalGroupNode {
  const header = cursor.segments[cursor.index]!;
  cursor.index += 1;

  const transactionSets: TransactionSetNode[] = [];
  let trailer: RawSegment | undefined;

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag === spec.group.trailerTag) {
      trailer = segment;
      cursor.index += 1;
      break;
    }
    if (
      segment.tag === spec.group.headerTag ||
      segment.tag === spec.interchange.headerTag ||
      segment.tag === spec.interchange.trailerTag
    ) {
      break;
    }
    if (segment.tag === spec.transaction.headerTag) {
      transactionSets.push(readTransactionSet(cursor, spec, errors));
      continue;
    }
    errors.push(
      createParseError(
        'envelope',
        `Segment "${segment.tag}" is inside a group but outside any transaction set.`,
        { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
      ),
    );
    cursor.index += 1;
  }

  const controlNumber = elementValue(header, spec.group.controlNumberPosition);
  if (!trailer) {
    errors.push(
      createParseError(
        'envelope',
        `Functional group ${controlNumber || '(no control number)'} has no "${spec.group.trailerTag}" trailer.`,
        { segmentTag: header.tag, segmentIndex: header.index, line: header.line },
      ),
    );
  } else {
    checkTrailer(
      header,
      trailer,
      transactionSets.length,
      spec.group,
      controlNumber,
      errors,
    );
  }

  return {
    functionalCode: elementValue(header, spec.group.functionalCodePosition),
    controlNumber,
    header,
    transactionSets,
    ...(trailer ? { trailer } : {}),
  };
}

function readOrphanGroup(
  cursor: Cursor,
  spec: EnvelopeSpec,
  errors: ParseError[],
): FunctionalGroupNode {
  const first = cursor.segments[cursor.index]!;
  const transactionSets: TransactionSetNode[] = [];

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag !== spec.transaction.headerTag) break;
    transactionSets.push(readTransactionSet(cursor, spec, errors));
  }

  return { functionalCode: '', controlNumber: '', header: first, transactionSets };
}

function readTransactionSet(
  cursor: Cursor,
  spec: EnvelopeSpec,
  errors: ParseError[],
): TransactionSetNode {
  const header = cursor.segments[cursor.index]!;
  cursor.index += 1;

  const segments: RawSegment[] = [];
  let trailer: RawSegment | undefined;

  while (cursor.index < cursor.segments.length) {
    const segment = peek(cursor)!;
    if (segment.tag === spec.transaction.trailerTag) {
      trailer = segment;
      cursor.index += 1;
      break;
    }
    if (
      segment.tag === spec.transaction.headerTag ||
      segment.tag === spec.group.headerTag ||
      segment.tag === spec.group.trailerTag ||
      segment.tag === spec.interchange.headerTag ||
      segment.tag === spec.interchange.trailerTag
    ) {
      break;
    }
    segments.push(segment);
    cursor.index += 1;
  }

  const controlNumber = elementValue(header, spec.transaction.controlNumberPosition);
  if (!trailer) {
    errors.push(
      createParseError(
        'envelope',
        `Transaction set ${controlNumber || '(no control number)'} has no "${spec.transaction.trailerTag}" trailer.`,
        { segmentTag: header.tag, segmentIndex: header.index, line: header.line },
      ),
    );
  } else {
    const declared = elementValue(trailer, spec.transaction.trailerCountPosition);
    // The transaction trailer counts every segment including header and trailer.
    const actual = segments.length + 2;
    if (declared && Number(declared) !== actual) {
      errors.push(
        createParseError(
          'envelope',
          `Transaction set ${controlNumber} declares ${declared} segments but contains ${actual}.`,
          {
            segmentTag: trailer.tag,
            segmentIndex: trailer.index,
            line: trailer.line,
            expected: declared,
            actual: String(actual),
          },
        ),
      );
    }
    checkControlNumber(trailer, spec.transaction, controlNumber, errors);
  }

  return {
    code: elementValue(header, spec.transaction.codePosition),
    controlNumber,
    header,
    segments,
    ...(trailer ? { trailer } : {}),
  };
}

function checkTrailer(
  header: RawSegment,
  trailer: RawSegment,
  childCount: number,
  level: EnvelopeLevelSpec,
  controlNumber: string,
  errors: ParseError[],
): void {
  const declared = elementValue(trailer, level.trailerCountPosition);
  if (declared && Number(declared) !== childCount) {
    errors.push(
      createParseError(
        'envelope',
        `"${header.tag}" ${controlNumber} declares ${declared} children but contains ${childCount}.`,
        {
          segmentTag: trailer.tag,
          segmentIndex: trailer.index,
          line: trailer.line,
          expected: declared,
          actual: String(childCount),
        },
      ),
    );
  }
  checkControlNumber(trailer, level, controlNumber, errors);
}

function checkControlNumber(
  trailer: RawSegment,
  level: EnvelopeLevelSpec,
  controlNumber: string,
  errors: ParseError[],
): void {
  const trailerControl = elementValue(trailer, level.trailerControlNumberPosition);
  if (trailerControl !== controlNumber) {
    errors.push(
      createParseError(
        'envelope',
        `"${level.trailerTag}" control number "${trailerControl}" does not match "${level.headerTag}" control number "${controlNumber}".`,
        {
          segmentTag: trailer.tag,
          segmentIndex: trailer.index,
          line: trailer.line,
          expected: controlNumber,
          actual: trailerControl,
        },
      ),
    );
  }
}

/** Flattens every transaction set in an envelope, in document order. */
export function allTransactionSets(
  envelope: EnvelopeNode,
): readonly TransactionSetNode[] {
  return envelope.interchanges.flatMap((interchange) =>
    interchange.groups.flatMap((group) => group.transactionSets),
  );
}
