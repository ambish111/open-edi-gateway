/**
 * Use case: turn a mapping id (+ optional partner) into a ResolvedMapping.
 *
 * Orchestration only. The ports say *where* mappings and code lists come from;
 * the domain's overlay-merger says *how* a base and an overlay combine and what
 * makes an overlay illegal. This use case knows neither YAML nor the file
 * system, which is why its tests need no files.
 */

import type { CodeList } from '../../domain/entities/code-list';
import type { ElementDef, MappingNodeDef, ResolvedMapping } from '../../domain/entities/mapping';
import { MappingError } from '../../domain/errors/mapping-error';
import {
  checkCodeListNarrowing,
  mergeOverlay,
  resolveMapping,
} from '../../domain/services/overlay-merger';
import type { CodeListRepositoryPort } from '../ports/code-list-repository.port';
import type {
  MappingId,
  MappingRepositoryPort,
} from '../ports/mapping-repository.port';

export interface LoadResolvedMappingRequest extends MappingId {
  /** When set, that partner's overlay is merged onto the base mapping. */
  readonly partner?: string;
}

export class LoadResolvedMappingUseCase {
  private readonly mappings: MappingRepositoryPort;
  private readonly codeLists: CodeListRepositoryPort;
  private readonly cache = new Map<string, ResolvedMapping>();

  constructor(mappings: MappingRepositoryPort, codeLists: CodeListRepositoryPort) {
    this.mappings = mappings;
    this.codeLists = codeLists;
  }

  async execute(request: LoadResolvedMappingRequest): Promise<ResolvedMapping> {
    const key = `${request.transactionSet}|${request.version ?? ''}|${request.partner ?? ''}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const base = await this.mappings.loadMapping(request);
    const codeLists = await this.codeLists.loadCodeLists();

    // Every `codesRef` must resolve, in the base and in anything an overlay
    // swaps in. A dangling reference would otherwise silently disable a code
    // list check at validation time.
    assertCodeRefsResolve(base.root, codeLists, 'base mapping');

    let merged = base;
    if (request.partner) {
      const overlay = await this.mappings.loadOverlay(request, request.partner);
      if (overlay) {
        merged = mergeOverlay(base, overlay);
        assertCodeRefsResolve(merged.root, codeLists, `overlay "${request.partner}"`);
        // Narrowing can only be judged once the referenced lists are in hand.
        checkCodeListNarrowing(base, merged, codeLists);
      }
    }

    const resolved = resolveMapping(merged, codeLists, request.partner);
    this.cache.set(key, resolved);
    return resolved;
  }
}

function assertCodeRefsResolve(
  nodes: readonly MappingNodeDef[],
  codeLists: ReadonlyMap<string, CodeList>,
  origin: string,
  path = '',
): void {
  for (const node of nodes) {
    const here = path.length === 0 ? nameOf(node) : `${path}/${nameOf(node)}`;
    if (node.kind === 'loop') {
      assertCodeRefsResolve(node.segments, codeLists, origin, here);
      continue;
    }
    for (const element of node.elements) {
      if (element.codesRef && !codeLists.has(element.codesRef)) {
        throw new MappingError(
          'unresolved_code_list',
          `The ${origin} references code list "${element.codesRef}" for "${element.field}", but no such list is loaded.`,
          `${here}[${elementLabel(element)}]`,
        );
      }
    }
  }
}

function nameOf(node: MappingNodeDef): string {
  return node.kind === 'segment' ? node.segment : node.loop;
}

function elementLabel(element: ElementDef): string {
  return element.component === undefined
    ? String(element.position)
    : `${element.position}.${element.component}`;
}
