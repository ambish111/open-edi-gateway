/**
 * A fault in the mapping configuration itself — not in a document.
 *
 * Unlike ParseError and ValidationError, this one *is* thrown: a mapping that
 * cannot be resolved is a deployment problem, and there is no useful partial
 * result to return.
 */
export class MappingError extends Error {
  /** Machine-readable reason, e.g. `overlay_loosens_min_occurs`. */
  readonly reason: string;
  /** Where in the mapping tree the fault was found, e.g. `ITEM_LOOP/ITEM`. */
  readonly at?: string;

  constructor(reason: string, message: string, at?: string) {
    super(at ? `${message} (at ${at})` : message);
    this.name = 'MappingError';
    this.reason = reason;
    this.at = at;
  }
}
