/**
 * Mapping-driven, tolerant structural parse.
 *
 * Walks a flat segment list against a mapping tree and produces the nested AST
 * the projector consumes. "Tolerant" means it never throws and never gives up:
 * structural problems are collected as ParseErrors while the best possible tree
 * is still built, because a partially-conforming document is usually still
 * worth reading.
 */

import type {
  ASTNode,
  DocumentAST,
  LoopASTNode,
  RawSegment,
  SegmentASTNode,
  TransactionSetNode,
} from '../entities/ast';
import type { LoopDef, MappingDef, MappingNodeDef } from '../entities/mapping';
import { createParseError, type ParseError } from '../errors/parse-error';

export interface BuildASTOptions {
  readonly transactionSet: string;
  readonly controlNumber: string;
}

export interface BuildASTResult {
  readonly ast: DocumentAST;
  readonly errors: readonly ParseError[];
}

interface Cursor {
  readonly segments: readonly RawSegment[];
  index: number;
}

interface Context {
  /** Mapping-tree path of the enclosing node, for diagnostics. */
  readonly defPath: string;
  /**
   * The trigger tag of the loop whose body we are currently inside.
   *
   * This is the whole fix for the loop re-entry problem: a node whose tag
   * equals this value must never report an overflow, because a repeat of the
   * enclosing loop's trigger always means "next iteration" — a decision made
   * one level up by the loop's own iteration control, never here.
   */
  readonly enclosingTrigger?: string;
}

function peek(cursor: Cursor): RawSegment | undefined {
  return cursor.segments[cursor.index];
}

function childPath(context: Context, name: string): string {
  return context.defPath ? `${context.defPath}/${name}` : name;
}

/** Every segment tag the mapping can place anywhere in its tree. */
function collectTags(nodes: readonly MappingNodeDef[], into: Set<string>): Set<string> {
  for (const node of nodes) {
    if (node.kind === 'segment') into.add(node.segment);
    else {
      into.add(node.triggerSegment);
      collectTags(node.segments, into);
    }
  }
  return into;
}

export function buildAST(
  segments: readonly RawSegment[],
  mapping: MappingDef,
  options: BuildASTOptions,
): BuildASTResult {
  const cursor: Cursor = { segments, index: 0 };
  const errors: ParseError[] = [];
  const unmatched: RawSegment[] = [];

  const children = matchSequence(mapping.root, cursor, errors, { defPath: '' });

  // Anything still unconsumed once every root node has had its turn cannot be
  // placed. A tag the mapping knows means the document is out of order; a tag it
  // does not know is simply foreign.
  const knownTags = collectTags(mapping.root, new Set<string>());
  while (cursor.index < cursor.segments.length) {
    const segment = cursor.segments[cursor.index]!;
    cursor.index += 1;
    unmatched.push(segment);
    errors.push(
      knownTags.has(segment.tag)
        ? createParseError(
            'order',
            `Segment "${segment.tag}" appeared after its position in the mapping had passed.`,
            { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
          )
        : createParseError(
            'unexpected_segment',
            `Segment "${segment.tag}" is not part of the "${mapping.transactionSet}" mapping.`,
            { segmentTag: segment.tag, segmentIndex: segment.index, line: segment.line },
          ),
    );
  }

  return {
    ast: {
      transactionSet: options.transactionSet,
      controlNumber: options.controlNumber,
      children,
      unmatched,
    },
    errors,
  };
}

/** Convenience wrapper for the common case of one envelope transaction set. */
export function buildASTFromTransactionSet(
  transactionSet: TransactionSetNode,
  mapping: MappingDef,
): BuildASTResult {
  return buildAST(transactionSet.segments, mapping, {
    transactionSet: transactionSet.code,
    controlNumber: transactionSet.controlNumber,
  });
}

/** Matches an ordered list of sibling mapping nodes against the cursor. */
function matchSequence(
  nodes: readonly MappingNodeDef[],
  cursor: Cursor,
  errors: ParseError[],
  context: Context,
): ASTNode[] {
  const matched: ASTNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'segment') matchSegment(node, cursor, errors, context, matched);
    else matchLoop(node, cursor, errors, context, matched);
  }
  return matched;
}

function matchSegment(
  def: Extract<MappingNodeDef, { kind: 'segment' }>,
  cursor: Cursor,
  errors: ParseError[],
  context: Context,
  into: ASTNode[],
): void {
  const defPath = childPath(context, def.segment);
  const isEnclosingTrigger = def.segment === context.enclosingTrigger;
  let count = 0;
  let first: RawSegment | undefined;

  while (peek(cursor)?.tag === def.segment) {
    // The one place the re-entry rule applies: stop consuming rather than
    // overflow, and let the enclosing loop start its next iteration.
    if (count >= def.maxOccurs && isEnclosingTrigger) break;

    const segment = peek(cursor)!;
    cursor.index += 1;
    first ??= segment;
    count += 1;
    const node: SegmentASTNode = { kind: 'segment', tag: def.segment, segment, def };
    into.push(node);
  }

  reportOccurrences(
    { min: def.minOccurs, max: def.maxOccurs, count, defPath, kind: 'Segment', name: def.segment },
    first,
    errors,
    { segmentTag: def.segment },
  );
}

function matchLoop(
  def: LoopDef,
  cursor: Cursor,
  errors: ParseError[],
  context: Context,
  into: ASTNode[],
): void {
  const defPath = childPath(context, def.loop);
  const childContext: Context = { defPath, enclosingTrigger: def.triggerSegment };
  let occurrence = 0;
  let first: RawSegment | undefined;

  while (peek(cursor)?.tag === def.triggerSegment) {
    const start = cursor.index;
    first ??= peek(cursor);

    const children = matchSequence(def.segments, cursor, errors, childContext);
    const node: LoopASTNode = {
      kind: 'loop',
      loopId: def.loop,
      occurrence,
      def,
      children,
    };
    into.push(node);
    occurrence += 1;

    if (cursor.index === start) {
      // The body matched nothing at all — a mapping whose loop body cannot
      // consume its own trigger. Consume one segment so we cannot spin forever.
      const stuck = peek(cursor)!;
      cursor.index += 1;
      errors.push(
        createParseError(
          'unexpected_segment',
          `Loop "${def.loop}" is triggered by "${def.triggerSegment}" but its body cannot consume that segment.`,
          {
            segmentTag: stuck.tag,
            segmentIndex: stuck.index,
            line: stuck.line,
            loopId: def.loop,
            defPath,
          },
        ),
      );
      break;
    }
  }

  reportOccurrences(
    { min: def.minOccurs, max: def.maxOccurs, count: occurrence, defPath, kind: 'Loop', name: def.loop },
    first,
    errors,
    { segmentTag: def.triggerSegment, loopId: def.loop },
  );
}

interface OccurrenceCheck {
  readonly min: number;
  readonly max: number;
  readonly count: number;
  readonly defPath: string;
  readonly kind: 'Segment' | 'Loop';
  readonly name: string;
}

function reportOccurrences(
  check: OccurrenceCheck,
  at: RawSegment | undefined,
  errors: ParseError[],
  details: { segmentTag: string; loopId?: string },
): void {
  const where = {
    ...details,
    defPath: check.defPath,
    ...(at ? { segmentIndex: at.index, line: at.line } : {}),
  };

  if (check.count > check.max) {
    errors.push(
      createParseError(
        'occurs_max',
        `${check.kind} "${check.name}" occurs ${check.count} times but at most ${check.max} are allowed.`,
        { ...where, expected: String(check.max), actual: String(check.count) },
      ),
    );
  }

  if (check.count === 0 && check.min > 0) {
    errors.push(
      createParseError('missing_required', `${check.kind} "${check.name}" is required but missing.`, {
        ...details,
        defPath: check.defPath,
        expected: String(check.min),
        actual: '0',
      }),
    );
    return;
  }

  if (check.count < check.min) {
    errors.push(
      createParseError(
        'occurs_min',
        `${check.kind} "${check.name}" occurs ${check.count} times but at least ${check.min} are required.`,
        { ...where, expected: String(check.min), actual: String(check.count) },
      ),
    );
  }
}
