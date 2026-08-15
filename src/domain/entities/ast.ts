/**
 * Structural entities produced by the tokenizer, envelope parser and AST builder.
 *
 * Everything here is plain data: no classes with behaviour, no I/O, no framework
 * types. Nothing in this file knows what a purchase order is — the shapes are
 * generic over any X12 transaction set.
 */

import type { LoopDef, SegmentDef } from './mapping';

/** The four X12 delimiters, detected from the interchange header. */
export interface Delimiters {
  /** Separates elements within a segment (ISA default `*`). */
  readonly element: string;
  /** Separates components within a composite element (ISA16, default `:`). */
  readonly component: string;
  /** Terminates a segment (default `~`). */
  readonly segment: string;
  /** Separates repetitions of a single element (ISA11 in 004020+, default `^`). */
  readonly repetition: string;
}

/** A single element inside a raw segment, before any mapping is applied. */
export interface RawElement {
  /** 1-based position within the segment: `BEG03` is position 3. */
  readonly position: number;
  /** The element value exactly as it appeared, with delimiters removed. */
  readonly value: string;
  /** Component values, present only when the component separator occurred. */
  readonly components?: readonly string[];
  /** Repetition values, present only when the repetition separator occurred. */
  readonly repetitions?: readonly string[];
}

/** A tokenized segment: a tag plus its elements, with source coordinates. */
export interface RawSegment {
  /** Segment identifier, e.g. the first element of the segment. */
  readonly tag: string;
  readonly elements: readonly RawElement[];
  /** 0-based index of this segment within the whole document. */
  readonly index: number;
  /** 1-based line number in the source text, for diagnostics. */
  readonly line: number;
  /** Character offset of the segment start in the source text. */
  readonly offset: number;
}

/** A transaction set: the segments between a transaction header and trailer. */
export interface TransactionSetNode {
  /** Transaction set code taken from the transaction header (e.g. ST01). */
  readonly code: string;
  /** Control number taken from the transaction header (e.g. ST02). */
  readonly controlNumber: string;
  readonly header: RawSegment;
  /** Segments strictly between header and trailer. */
  readonly segments: readonly RawSegment[];
  readonly trailer?: RawSegment;
}

/** A functional group: transaction sets sharing one group header. */
export interface FunctionalGroupNode {
  /** Functional identifier code from the group header (e.g. GS01). */
  readonly functionalCode: string;
  readonly controlNumber: string;
  readonly header: RawSegment;
  readonly transactionSets: readonly TransactionSetNode[];
  readonly trailer?: RawSegment;
}

/** An interchange: functional groups sharing one interchange header. */
export interface InterchangeNode {
  readonly controlNumber: string;
  readonly senderId: string;
  readonly receiverId: string;
  readonly header: RawSegment;
  readonly groups: readonly FunctionalGroupNode[];
  readonly trailer?: RawSegment;
}

/** The full envelope structure of one input document. */
export interface EnvelopeNode {
  readonly delimiters: Delimiters;
  readonly interchanges: readonly InterchangeNode[];
}

/**
 * A segment matched against a mapping definition.
 *
 * `def` is carried on the node so the projector never has to re-walk the mapping
 * tree in parallel with the AST.
 */
export interface SegmentASTNode {
  readonly kind: 'segment';
  readonly tag: string;
  readonly segment: RawSegment;
  readonly def: SegmentDef;
}

/** One iteration of a mapping loop, with its matched children. */
export interface LoopASTNode {
  readonly kind: 'loop';
  readonly loopId: string;
  /** 0-based index of this iteration among sibling iterations of the same loop. */
  readonly occurrence: number;
  readonly def: LoopDef;
  readonly children: readonly ASTNode[];
}

export type ASTNode = SegmentASTNode | LoopASTNode;

/** The mapping-shaped tree built for a single transaction set. */
export interface DocumentAST {
  /** Transaction set code the mapping was applied to. */
  readonly transactionSet: string;
  readonly controlNumber: string;
  readonly children: readonly ASTNode[];
  /** Segments that could not be placed anywhere in the mapping tree. */
  readonly unmatched: readonly RawSegment[];
}
