/** A reusable set of allowed element values, referenced by `codesRef`. */

export interface CodeListEntry {
  readonly code: string;
  readonly description?: string;
}

export interface CodeList {
  /** Registry key referenced by `ElementDef.codesRef`. */
  readonly id: string;
  readonly name?: string;
  readonly codes: readonly CodeListEntry[];
}
