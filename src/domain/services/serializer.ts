/**
 * The inverse of tokenizer + envelope-parser: segments -> EDI text.
 *
 * Pure and deterministic. The envelope templates below describe the standard
 * X12 wrapper in data rather than code, for the same reason the parser takes an
 * EnvelopeSpec: the envelope convention should be replaceable without editing
 * this file.
 */

import type { Delimiters } from '../entities/ast';
import { DEFAULT_DELIMITERS } from './tokenizer';

/** A segment about to be written: a tag plus positional element values. */
export interface OutboundSegment {
  readonly tag: string;
  /** Element values by 0-based order; index 0 is element 1. */
  readonly elements: readonly string[];
}

/** Trailing empty elements carry no information and are trimmed on output. */
function trimTrailingEmpty(values: readonly string[]): string[] {
  const trimmed = [...values];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') trimmed.pop();
  return trimmed;
}

export interface SerializeOptions {
  readonly delimiters?: Delimiters;
  /** Emit a newline after each segment terminator (readability, not protocol). */
  readonly lineBreaks?: boolean;
  /** Keep trailing empty elements instead of trimming them. */
  readonly keepTrailingEmpty?: boolean;
}

/** Writes segments as EDI text. */
export function serializeSegments(
  segments: readonly OutboundSegment[],
  options: SerializeOptions = {},
): string {
  const delimiters = options.delimiters ?? DEFAULT_DELIMITERS;
  const separator = options.lineBreaks ? '\n' : '';

  return segments
    .map((segment) => {
      const values = options.keepTrailingEmpty
        ? [...segment.elements]
        : trimTrailingEmpty(segment.elements);
      const body = values.length > 0 ? delimiters.element + values.join(delimiters.element) : '';
      return `${segment.tag}${body}${delimiters.segment}${separator}`;
    })
    .join('');
}

/* ------------------------------------------------------------------ *
 * Envelope construction
 * ------------------------------------------------------------------ */

/** How one fixed-width envelope element is written. */
interface EnvelopeField {
  readonly value: string;
  /** Pad (or truncate) to exactly this width; omitted means variable width. */
  readonly width?: number;
  readonly pad?: 'left' | 'right';
}

function render(field: EnvelopeField): string {
  if (field.width === undefined) return field.value;
  const value = field.value.slice(0, field.width);
  return field.pad === 'left' ? value.padStart(field.width, '0') : value.padEnd(field.width, ' ');
}

export interface EnvelopeOptions {
  readonly senderId?: string;
  readonly receiverId?: string;
  readonly senderQualifier?: string;
  readonly receiverQualifier?: string;
  /** CCYYMMDD. Defaults are fixed so generation stays deterministic. */
  readonly date?: string;
  /** HHMM. */
  readonly time?: string;
  readonly interchangeControlNumber?: string;
  readonly groupControlNumber?: string;
  readonly transactionControlNumber?: string;
  /** Functional identifier for the group header; comes from the mapping. */
  readonly functionalCode?: string;
  /** Standards version for the group trailer, e.g. `004010`. */
  readonly version?: string;
  readonly usageIndicator?: 'P' | 'T';
  readonly delimiters?: Delimiters;
}

const DEFAULT_ENVELOPE: Required<
  Omit<EnvelopeOptions, 'delimiters' | 'functionalCode' | 'version'>
> = {
  senderId: 'SENDER',
  receiverId: 'RECEIVER',
  senderQualifier: 'ZZ',
  receiverQualifier: 'ZZ',
  date: '20000101',
  time: '0000',
  interchangeControlNumber: '000000001',
  groupControlNumber: '1',
  transactionControlNumber: '0001',
  usageIndicator: 'T',
};

/**
 * Wraps body segments in a standard X12 interchange.
 *
 * The interchange header is fixed-width by specification, which is exactly what
 * makes delimiter detection work on the way back in — so the widths here are
 * not cosmetic.
 */
export function wrapInEnvelope(
  body: readonly OutboundSegment[],
  transactionSet: string,
  options: EnvelopeOptions = {},
): OutboundSegment[] {
  const o = { ...DEFAULT_ENVELOPE, ...options };
  const delimiters = options.delimiters ?? DEFAULT_DELIMITERS;
  const version = options.version ?? '004010';
  const functionalCode = options.functionalCode ?? 'ZZ';
  const shortDate = o.date.slice(2);

  const interchangeFields: EnvelopeField[] = [
      { value: '00', width: 2 },
      { value: '', width: 10 },
      { value: '00', width: 2 },
      { value: '', width: 10 },
      { value: o.senderQualifier, width: 2 },
      { value: o.senderId, width: 15 },
      { value: o.receiverQualifier, width: 2 },
      { value: o.receiverId, width: 15 },
      { value: shortDate, width: 6 },
      { value: o.time, width: 4 },
      { value: 'U', width: 1 },
      { value: '00401', width: 5 },
      { value: o.interchangeControlNumber, width: 9, pad: 'left' },
      { value: '0', width: 1 },
      { value: o.usageIndicator, width: 1 },
    { value: delimiters.component, width: 1 },
  ];

  const interchangeHeader: OutboundSegment = {
    tag: 'ISA',
    elements: interchangeFields.map(render),
  };

  const groupHeader: OutboundSegment = {
    tag: 'GS',
    elements: [
      functionalCode,
      o.senderId,
      o.receiverId,
      o.date,
      o.time,
      o.groupControlNumber,
      'X',
      version,
    ],
  };

  const transactionHeader: OutboundSegment = {
    tag: 'ST',
    elements: [transactionSet, o.transactionControlNumber],
  };

  // The transaction trailer counts its own header and trailer as well.
  const transactionTrailer: OutboundSegment = {
    tag: 'SE',
    elements: [String(body.length + 2), o.transactionControlNumber],
  };
  const groupTrailer: OutboundSegment = {
    tag: 'GE',
    elements: ['1', o.groupControlNumber],
  };
  const interchangeTrailer: OutboundSegment = {
    tag: 'IEA',
    elements: ['1', o.interchangeControlNumber],
  };

  return [
    interchangeHeader,
    groupHeader,
    transactionHeader,
    ...body,
    transactionTrailer,
    groupTrailer,
    interchangeTrailer,
  ];
}

/** Convenience: wrap in an envelope and write the whole thing as text. */
export function serializeDocument(
  body: readonly OutboundSegment[],
  transactionSet: string,
  envelope: EnvelopeOptions = {},
  serialize: SerializeOptions = {},
): string {
  // Note the interchange header needs no special handling here: its blank
  // fields are runs of spaces, not empty elements, so trimming leaves them be.
  return serializeSegments(wrapInEnvelope(body, transactionSet, envelope), {
    ...serialize,
    delimiters: serialize.delimiters ?? envelope.delimiters,
  });
}
