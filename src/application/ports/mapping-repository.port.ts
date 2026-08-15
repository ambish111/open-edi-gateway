/**
 * Port: where mappings and partner overlays come from.
 *
 * Declared by the Application layer, implemented by Adapters. Note that this
 * port deals in domain types only — nothing here hints that mappings happen to
 * live in YAML files today.
 */

import type { MappingDef, OverlayDef } from '../../domain/entities/mapping';

/** Identifies one mapping: a transaction set within a standard version. */
export interface MappingId {
  readonly transactionSet: string;
  /**
   * Names the mapping set a transaction set belongs to (for the bundled files,
   * `x12-4010`). This is not the same as the X12 release code a mapping
   * declares internally — one mapping set may pin several release codes.
   * Omitted means "whichever set the repository considers default".
   */
  readonly version?: string;
}

export interface MappingRepositoryPort {
  /** Loads a base mapping. Rejects with MappingError when it cannot be read. */
  loadMapping(id: MappingId): Promise<MappingDef>;

  /** Loads a partner overlay, or null when that partner has none. */
  loadOverlay(id: MappingId, partner: string): Promise<OverlayDef | null>;

  /** Lists the mappings this repository can serve. */
  listMappings(): Promise<MappingId[]>;
}
