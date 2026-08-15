/**
 * Port: where code lists come from.
 *
 * Declared by the Application layer, implemented by Adapters. The use cases
 * only ever see this interface, which is why they can be tested with a plain
 * in-memory Map and no files at all.
 */

import type { CodeList } from '../../domain/entities/code-list';

export interface CodeListRepositoryPort {
  /** Loads every known code list, keyed by the id a `codesRef` refers to. */
  loadCodeLists(): Promise<Map<string, CodeList>>;
}
