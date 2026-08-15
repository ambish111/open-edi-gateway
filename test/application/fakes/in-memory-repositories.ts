/**
 * Fake port implementations: plain in-memory objects, no files, no YAML.
 *
 * These exist to prove a specific architectural claim — that the use cases
 * depend only on the port interfaces. If a use case ever reaches for the file
 * system or for YAML specifics, these fakes stop being sufficient and the
 * application tests break, which is exactly the alarm we want.
 */

import type { CodeList } from '../../../src/domain/entities/code-list';
import type { MappingDef, OverlayDef } from '../../../src/domain/entities/mapping';
import { MappingError } from '../../../src/domain/errors/mapping-error';
import type { CodeListRepositoryPort } from '../../../src/application/ports/code-list-repository.port';
import type {
  MappingId,
  MappingRepositoryPort,
} from '../../../src/application/ports/mapping-repository.port';

export class InMemoryMappingRepository implements MappingRepositoryPort {
  readonly loadMappingCalls: MappingId[] = [];
  readonly loadOverlayCalls: { id: MappingId; partner: string }[] = [];

  private readonly mappings = new Map<string, MappingDef>();
  private readonly overlays = new Map<string, OverlayDef>();

  constructor(mappings: readonly MappingDef[] = [], overlays: readonly OverlayDef[] = []) {
    for (const mapping of mappings) this.addMapping(mapping);
    for (const overlay of overlays) this.addOverlay(overlay);
  }

  addMapping(mapping: MappingDef): this {
    this.mappings.set(key(mapping.transactionSet, mapping.version), mapping);
    return this;
  }

  addOverlay(overlay: OverlayDef): this {
    this.overlays.set(
      `${overlay.partner}|${overlay.transactionSet}|${overlay.version ?? ''}`,
      overlay,
    );
    return this;
  }

  async loadMapping(id: MappingId): Promise<MappingDef> {
    this.loadMappingCalls.push(id);
    const found =
      this.mappings.get(key(id.transactionSet, id.version)) ??
      [...this.mappings.values()].find((m) => m.transactionSet === id.transactionSet);
    if (!found) {
      throw new MappingError(
        'mapping_not_found',
        `No mapping for transaction set "${id.transactionSet}".`,
      );
    }
    return found;
  }

  async loadOverlay(id: MappingId, partner: string): Promise<OverlayDef | null> {
    this.loadOverlayCalls.push({ id, partner });
    return (
      this.overlays.get(`${partner}|${id.transactionSet}|${id.version ?? ''}`) ??
      [...this.overlays.values()].find(
        (o) => o.partner === partner && o.transactionSet === id.transactionSet,
      ) ??
      null
    );
  }

  async listMappings(): Promise<MappingId[]> {
    return [...this.mappings.values()].map((m) => ({
      transactionSet: m.transactionSet,
      version: m.version,
    }));
  }
}

function key(transactionSet: string, version?: string): string {
  return `${transactionSet}|${version ?? ''}`;
}

export class InMemoryCodeListRepository implements CodeListRepositoryPort {
  loadCount = 0;
  private readonly lists: Map<string, CodeList>;

  constructor(lists: ReadonlyMap<string, CodeList> | readonly CodeList[] = []) {
    this.lists =
      lists instanceof Map
        ? new Map(lists)
        : new Map((lists as readonly CodeList[]).map((list) => [list.id, list]));
  }

  async loadCodeLists(): Promise<Map<string, CodeList>> {
    this.loadCount += 1;
    return new Map(this.lists);
  }
}
