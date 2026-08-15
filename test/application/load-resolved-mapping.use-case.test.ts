import { describe, expect, it } from 'vitest';
import { LoadResolvedMappingUseCase } from '../../src/application/use-cases/load-resolved-mapping.use-case';
import { MappingError } from '../../src/domain/errors/mapping-error';
import type { CodeList } from '../../src/domain/entities/code-list';
import type { LoopDef, OverlayDef, SegmentDef } from '../../src/domain/entities/mapping';
import {
  InMemoryCodeListRepository,
  InMemoryMappingRepository,
} from './fakes/in-memory-repositories';
import { SYNTHETIC_CODE_LISTS, SYNTHETIC_MAPPING } from '../domain/fixtures/synthetic-mapping';

function useCase(options: {
  overlays?: OverlayDef[];
  codeLists?: ReadonlyMap<string, CodeList> | CodeList[];
} = {}) {
  const mappings = new InMemoryMappingRepository([SYNTHETIC_MAPPING], options.overlays ?? []);
  const codeLists = new InMemoryCodeListRepository(options.codeLists ?? SYNTHETIC_CODE_LISTS);
  return { useCase: new LoadResolvedMappingUseCase(mappings, codeLists), mappings, codeLists };
}

const legalOverlay: OverlayDef = {
  partner: 'ACME',
  transactionSet: 'XYZ',
  root: [{ kind: 'loop', loop: 'PTY_LOOP', minOccurs: 1, maxOccurs: 2 }],
};

describe('LoadResolvedMappingUseCase', () => {
  it('loads a base mapping and attaches the code lists', async () => {
    const { useCase: sut } = useCase();
    const resolved = await sut.execute({ transactionSet: 'XYZ' });

    expect(resolved.transactionSet).toBe('XYZ');
    expect(resolved.codeLists.get('uom_codes')!.codes).toHaveLength(3);
    expect(resolved.partner).toBeUndefined();
  });

  it('needs no files or YAML — only the ports', async () => {
    // The fakes are plain objects. If this test ever needs a fixture file, a
    // use case has started depending on the adapter layer.
    const { useCase: sut, mappings } = useCase();
    await sut.execute({ transactionSet: 'XYZ' });

    expect(mappings.loadMappingCalls).toEqual([{ transactionSet: 'XYZ' }]);
  });

  it('merges a partner overlay when a partner is named', async () => {
    const { useCase: sut } = useCase({ overlays: [legalOverlay] });
    const resolved = await sut.execute({ transactionSet: 'XYZ', partner: 'ACME' });

    const parties = resolved.root.find(
      (n): n is LoopDef => n.kind === 'loop' && n.loop === 'PTY_LOOP',
    )!;
    expect(parties).toMatchObject({ minOccurs: 1, maxOccurs: 2 });
    expect(resolved.partner).toBe('ACME');
  });

  it('does not look for an overlay when no partner is named', async () => {
    const { useCase: sut, mappings } = useCase({ overlays: [legalOverlay] });
    await sut.execute({ transactionSet: 'XYZ' });

    expect(mappings.loadOverlayCalls).toEqual([]);
  });

  it('falls back to the base mapping when the partner has no overlay', async () => {
    const { useCase: sut } = useCase();
    const resolved = await sut.execute({ transactionSet: 'XYZ', partner: 'NOBODY' });

    expect(resolved.root).toEqual(SYNTHETIC_MAPPING.root);
    expect(resolved.partner).toBe('NOBODY');
  });

  it('rejects an illegal overlay at load time', async () => {
    const illegal: OverlayDef = {
      partner: 'LOOSE',
      transactionSet: 'XYZ',
      root: [{ kind: 'loop', loop: 'ITEM_LOOP', minOccurs: 0 }],
    };
    const { useCase: sut } = useCase({ overlays: [illegal] });

    await expect(sut.execute({ transactionSet: 'XYZ', partner: 'LOOSE' })).rejects.toThrow(
      MappingError,
    );
    await expect(sut.execute({ transactionSet: 'XYZ', partner: 'LOOSE' })).rejects.toThrow(
      /may only tighten/,
    );
  });

  it('rejects an overlay that swaps in a wider code list', async () => {
    const wider: CodeList = {
      id: 'wide_uom',
      codes: [{ code: 'EA' }, { code: 'CA' }, { code: 'LB' }, { code: 'XX' }],
    };
    const overlay: OverlayDef = {
      partner: 'WIDE',
      transactionSet: 'XYZ',
      root: [
        {
          kind: 'loop',
          loop: 'ITEM_LOOP',
          segments: [
            { kind: 'segment', segment: 'ITM', elements: [{ position: 4, codesRef: 'wide_uom' }] },
          ],
        },
      ],
    };

    const { useCase: sut } = useCase({
      overlays: [overlay],
      codeLists: new Map([...SYNTHETIC_CODE_LISTS, ['wide_uom', wider]]),
    });

    await expect(sut.execute({ transactionSet: 'XYZ', partner: 'WIDE' })).rejects.toThrow(/"XX"/);
  });

  it('accepts an overlay that swaps in a narrower code list', async () => {
    const narrower: CodeList = { id: 'narrow_uom', codes: [{ code: 'EA' }] };
    const overlay: OverlayDef = {
      partner: 'NARROW',
      transactionSet: 'XYZ',
      root: [
        {
          kind: 'loop',
          loop: 'ITEM_LOOP',
          segments: [
            {
              kind: 'segment',
              segment: 'ITM',
              elements: [{ position: 4, codesRef: 'narrow_uom' }],
            },
          ],
        },
      ],
    };

    const { useCase: sut } = useCase({
      overlays: [overlay],
      codeLists: new Map([...SYNTHETIC_CODE_LISTS, ['narrow_uom', narrower]]),
    });

    const resolved = await sut.execute({ transactionSet: 'XYZ', partner: 'NARROW' });
    const items = resolved.root.find(
      (n): n is LoopDef => n.kind === 'loop' && n.loop === 'ITEM_LOOP',
    )!;
    const itm = items.segments.find(
      (n): n is SegmentDef => n.kind === 'segment' && n.segment === 'ITM',
    )!;
    expect(itm.elements[3]!.codesRef).toBe('narrow_uom');
  });

  it('rejects a mapping whose codesRef does not resolve', async () => {
    const { useCase: sut } = useCase({ codeLists: [] });

    await expect(sut.execute({ transactionSet: 'XYZ' })).rejects.toThrow(MappingError);
    await expect(sut.execute({ transactionSet: 'XYZ' })).rejects.toThrow(
      /references code list "purpose_codes"/,
    );
  });

  it('names the element whose codesRef is dangling', async () => {
    const { useCase: sut } = useCase({ codeLists: [] });
    const error = await sut.execute({ transactionSet: 'XYZ' }).catch((e: unknown) => e);

    expect((error as MappingError).at).toBe('HDR[1]');
  });

  it('propagates a repository failure unchanged', async () => {
    const { useCase: sut } = useCase();
    await expect(sut.execute({ transactionSet: 'MISSING' })).rejects.toThrow(
      /No mapping for transaction set "MISSING"/,
    );
  });

  it('caches a resolved mapping per id and partner', async () => {
    const { useCase: sut, mappings, codeLists } = useCase({ overlays: [legalOverlay] });

    const first = await sut.execute({ transactionSet: 'XYZ' });
    const second = await sut.execute({ transactionSet: 'XYZ' });
    expect(second).toBe(first);
    expect(mappings.loadMappingCalls).toHaveLength(1);
    expect(codeLists.loadCount).toBe(1);

    const withPartner = await sut.execute({ transactionSet: 'XYZ', partner: 'ACME' });
    expect(withPartner).not.toBe(first);
    expect(mappings.loadMappingCalls).toHaveLength(2);
  });
});
