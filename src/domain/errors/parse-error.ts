/**
 * Structural problems found while tokenizing or building the AST.
 *
 * A ParseError is *returned*, never thrown: parsing is tolerant, so a document
 * with structural problems still yields the best AST we could build alongside
 * the list of what went wrong.
 */

export type ParseErrorRule =
  /** A segment or loop required by the mapping never appeared. */
  | 'missing_required'
  /** More occurrences than `maxOccurs` allows. */
  | 'occurs_max'
  /** Fewer occurrences than `minOccurs` requires. */
  | 'occurs_min'
  /** The segment belongs to this mapping, but appeared after its slot passed. */
  | 'order'
  /** The segment tag is not part of this mapping at all. */
  | 'unexpected_segment'
  /** The input could not be tokenized (empty, truncated, bad delimiters). */
  | 'malformed'
  /** Interchange/group/transaction envelope is incomplete or mismatched. */
  | 'envelope';

export interface ParseError {
  readonly rule: ParseErrorRule;
  readonly message: string;
  /** Segment tag involved, when the error is about a specific segment. */
  readonly segmentTag?: string;
  /** 0-based index of the offending segment in the document. */
  readonly segmentIndex?: number;
  /** 1-based line number in the source text. */
  readonly line?: number;
  /** Loop id whose body the error occurred in. */
  readonly loopId?: string;
  /** Mapping-tree path of the definition involved, e.g. `ITEM_LOOP/CHARGE_LOOP/CHG`. */
  readonly defPath?: string;
  readonly expected?: string;
  readonly actual?: string;
}

/** Builds a ParseError, dropping keys whose value is undefined. */
export function createParseError(
  rule: ParseErrorRule,
  message: string,
  details: Omit<ParseError, 'rule' | 'message'> = {},
): ParseError {
  const error: Record<string, unknown> = { rule, message };
  for (const [key, value] of Object.entries(details)) {
    if (value !== undefined) error[key] = value;
  }
  return error as unknown as ParseError;
}
