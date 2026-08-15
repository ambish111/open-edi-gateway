import { describe, expect, it } from 'vitest';
import {
  checkCodeListNarrowing,
  mergeOverlay,
  resolveMapping,
} from '../../src/domain/services/overlay-merger';
import { MappingError } from '../../src/domain/errors/mapping-error';
import type { CodeList } from '../../src/domain/entities/code-list';
import type {
  LoopDef,
  MappingDef,
  OverlayDef,
  SegmentDef,
} from '../../src/domain/entities/mapping';
import { SYNTHETIC_CODE_LISTS, SYNTHETIC_MAPPING } from './fixtures/synthetic-mapping';

function overlay(partial: Partial<OverlayDef> = {}): OverlayDef {
  return { partner: 'ACME', transactionSet: 'XYZ', ...partial };
}

function findSegment(mapping: MappingDef, tag: string): SegmentDef {
  const found = mapping.root.find(
    (n): n is SegmentDef => n.kind === 'segment' && n.segment === tag,
  );
  if (!found) throw new Error(`no segment ${tag}`);
  return found;
}

function findLoop(mapping: MappingDef, id: string): LoopDef {
  const found = mapping.root.find((n): n is LoopDef => n.kind === 'loop' && n.loop === id);
  if (!found) throw new Error(`no loop ${id}`);
  return found;
}

describe('mergeOverlay: legal tightening', () => {
  it('returns the base mapping untouched when the overlay adds nothing', () => {
    const merged = mergeOverlay(SYNTHETIC_MAPPING, overlay());
    expect(merged.root).toEqual(SYNTHETIC_MAPPING.root);
  });

  it('raises minOccurs and lowers maxOccurs', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({ root: [{ kind: 'loop', loop: 'PTY_LOOP', minOccurs: 1, maxOccurs: 2 }] }),
    );

    expect(findLoop(merged, 'PTY_LOOP')).toMatchObject({ minOccurs: 1, maxOccurs: 2 });
    // The base object itself is not mutated.
    expect(findLoop(SYNTHETIC_MAPPING, 'PTY_LOOP')).toMatchObject({
      minOccurs: 0,
      maxOccurs: 3,
    });
  });

  it('makes an optional element required', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'segment',
            segment: 'HDR',
            elements: [{ position: 4, required: true }],
          },
        ],
      }),
    );

    const orderType = findSegment(merged, 'HDR').elements.find((e) => e.position === 4)!;
    expect(orderType.required).toBe(true);
    expect(orderType.field).toBe('order_type_code');
  });

  it('narrows an inline code list to a subset', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'loop',
            loop: 'ITEM_LOOP',
            segments: [
              {
                kind: 'loop',
                loop: 'CHG_LOOP',
                segments: [
                  { kind: 'segment', segment: 'CHG', elements: [{ position: 1, codes: ['A'] }] },
                ],
              },
            ],
          },
        ],
      }),
    );

    const chgLoop = findLoop(merged, 'ITEM_LOOP').segments.find(
      (n): n is LoopDef => n.kind === 'loop',
    )!;
    const chg = chgLoop.segments[0] as SegmentDef;
    expect(chg.elements[0]!.codes).toEqual(['A']);
  });

  it('tightens a nested loop two levels deep without touching its siblings', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'loop',
            loop: 'ITEM_LOOP',
            maxOccurs: 10,
            segments: [{ kind: 'loop', loop: 'CHG_LOOP', maxOccurs: 2 }],
          },
        ],
      }),
    );

    const items = findLoop(merged, 'ITEM_LOOP');
    expect(items.maxOccurs).toBe(10);
    expect((items.segments[0] as SegmentDef).segment).toBe('ITM');
    expect((items.segments[2] as LoopDef).maxOccurs).toBe(2);
  });

  it('tightens minLength and maxLength', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'segment',
            segment: 'HDR',
            elements: [{ position: 2, minLength: 3, maxLength: 8 }],
          },
        ],
      }),
    );

    expect(findSegment(merged, 'HDR').elements[1]).toMatchObject({
      minLength: 3,
      maxLength: 8,
    });
  });

  it('adds a conditional rule and keeps every base rule', () => {
    const base: MappingDef = {
      ...SYNTHETIC_MAPPING,
      conditionalRules: [
        {
          id: 'base-rule',
          if: { path: 'header.purpose_code', equals: '00' },
          then: { path: 'header.order_number', rule: 'required' },
        },
      ],
    };

    const merged = mergeOverlay(
      base,
      overlay({
        conditionalRules: [
          {
            id: 'partner-rule',
            if: { path: 'header.order_type_code', equals: 'BK' },
            then: { path: 'header.contract', rule: 'required' },
          },
        ],
      }),
    );

    expect(merged.conditionalRules!.map((r) => r.id)).toEqual(['base-rule', 'partner-rule']);
  });

  it('lets an overlay override a base rule by id without dropping others', () => {
    const base: MappingDef = {
      ...SYNTHETIC_MAPPING,
      conditionalRules: [
        {
          id: 'shared',
          if: { path: 'a', equals: 'x' },
          then: { path: 'b', rule: 'required' },
        },
        { id: 'kept', if: { path: 'c', equals: 'y' }, then: { path: 'd', rule: 'required' } },
      ],
    };

    const merged = mergeOverlay(
      base,
      overlay({
        conditionalRules: [
          {
            id: 'shared',
            if: { path: 'a', equals: 'x' },
            then: { path: 'b', rule: 'forbidden' },
          },
        ],
      }),
    );

    expect(merged.conditionalRules!.map((r) => r.id)).toEqual(['shared', 'kept']);
    expect(merged.conditionalRules![0]!.then.rule).toBe('forbidden');
  });
});

describe('mergeOverlay: illegal loosening is rejected', () => {
  function expectRejected(def: Partial<OverlayDef>, reason: string): MappingError {
    let thrown: unknown;
    try {
      mergeOverlay(SYNTHETIC_MAPPING, overlay(def));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MappingError);
    const error = thrown as MappingError;
    expect(error.reason).toBe(reason);
    return error;
  }

  it('rejects lowering minOccurs below the base', () => {
    const error = expectRejected(
      { root: [{ kind: 'loop', loop: 'ITEM_LOOP', minOccurs: 0 }] },
      'overlay_loosens_min_occurs',
    );
    expect(error.message).toContain('may only tighten');
    expect(error.at).toBe('ITEM_LOOP');
  });

  it('rejects raising maxOccurs above the base', () => {
    const error = expectRejected(
      { root: [{ kind: 'loop', loop: 'PTY_LOOP', maxOccurs: 99 }] },
      'overlay_loosens_max_occurs',
    );
    expect(error.message).toContain('from 3 to 99');
  });

  it('rejects removing a required flag', () => {
    const error = expectRejected(
      {
        root: [
          { kind: 'segment', segment: 'HDR', elements: [{ position: 2, required: false }] },
        ],
      },
      'overlay_removes_required',
    );
    expect(error.at).toBe('HDR[2]');
  });

  it('rejects widening an inline code list', () => {
    const error = expectRejected(
      {
        root: [
          {
            kind: 'loop',
            loop: 'ITEM_LOOP',
            segments: [
              {
                kind: 'loop',
                loop: 'CHG_LOOP',
                segments: [
                  {
                    kind: 'segment',
                    segment: 'CHG',
                    elements: [{ position: 1, codes: ['A', 'C', 'Z'] }],
                  },
                ],
              },
            ],
          },
        ],
      },
      'overlay_widens_codes',
    );
    expect(error.message).toContain('"Z"');
  });

  it('rejects relaxing maxLength', () => {
    expectRejected(
      { root: [{ kind: 'segment', segment: 'HDR', elements: [{ position: 2, maxLength: 50 }] }] },
      'overlay_loosens_max_length',
    );
  });

  it('rejects relaxing minLength', () => {
    const base: MappingDef = {
      ...SYNTHETIC_MAPPING,
      root: [
        {
          kind: 'segment',
          segment: 'HDR',
          minOccurs: 1,
          maxOccurs: 1,
          elements: [{ position: 1, field: 'x', minLength: 5 }],
        },
      ],
    };
    expect(() =>
      mergeOverlay(
        base,
        overlay({
          root: [{ kind: 'segment', segment: 'HDR', elements: [{ position: 1, minLength: 2 }] }],
        }),
      ),
    ).toThrow(/lowers minLength/);
  });

  it('rejects changing an element type', () => {
    expectRejected(
      {
        root: [
          { kind: 'segment', segment: 'HDR', elements: [{ position: 2, type: 'integer' }] },
        ],
      },
      'overlay_changes_type',
    );
  });

  it('rejects changing an element format', () => {
    expectRejected(
      {
        root: [
          { kind: 'segment', segment: 'HDR', elements: [{ position: 3, format: 'YYMMDD' }] },
        ],
      },
      'overlay_changes_format',
    );
  });

  it('rejects a node the base mapping does not define', () => {
    const error = expectRejected(
      { root: [{ kind: 'loop', loop: 'NOT_A_LOOP', maxOccurs: 1 }] },
      'overlay_unknown_node',
    );
    expect(error.message).toContain('NOT_A_LOOP');
  });

  it('rejects an element the base mapping does not define', () => {
    expectRejected(
      { root: [{ kind: 'segment', segment: 'HDR', elements: [{ position: 99, required: true }] }] },
      'overlay_unknown_element',
    );
  });

  it('rejects an overlay whose occurrence bounds cross', () => {
    expectRejected(
      { root: [{ kind: 'loop', loop: 'PTY_LOOP', minOccurs: 3, maxOccurs: 2 }] },
      'overlay_impossible_occurrences',
    );
  });

  it('rejects an overlay aimed at another transaction set', () => {
    expect(() =>
      mergeOverlay(SYNTHETIC_MAPPING, overlay({ transactionSet: 'ZZZ' })),
    ).toThrow(MappingError);
  });

  it('rejects an overlay aimed at another version', () => {
    expect(() =>
      mergeOverlay(SYNTHETIC_MAPPING, overlay({ version: '999999' })),
    ).toThrow(/version/);
  });
});

describe('checkCodeListNarrowing', () => {
  const narrower: CodeList = { id: 'narrow_purpose', codes: [{ code: '00' }] };
  const wider: CodeList = {
    id: 'wide_purpose',
    codes: [{ code: '00' }, { code: '01' }, { code: '05' }, { code: '99' }],
  };
  const lists = new Map([...SYNTHETIC_CODE_LISTS, ['narrow_purpose', narrower], ['wide_purpose', wider]]);

  it('accepts swapping in a referenced list that is a subset', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'segment',
            segment: 'HDR',
            elements: [{ position: 1, codesRef: 'narrow_purpose' }],
          },
        ],
      }),
    );

    expect(findSegment(merged, 'HDR').elements[0]!.codesRef).toBe('narrow_purpose');
    expect(() => checkCodeListNarrowing(SYNTHETIC_MAPPING, merged, lists)).not.toThrow();
  });

  it('rejects swapping in a referenced list that is wider', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'segment',
            segment: 'HDR',
            elements: [{ position: 1, codesRef: 'wide_purpose' }],
          },
        ],
      }),
    );

    // The merge itself cannot tell; the check with the lists in hand can.
    expect(() => checkCodeListNarrowing(SYNTHETIC_MAPPING, merged, lists)).toThrow(MappingError);
    expect(() => checkCodeListNarrowing(SYNTHETIC_MAPPING, merged, lists)).toThrow(/"99"/);
  });

  it('rejects an inline list that widens a referenced base list', () => {
    const merged = mergeOverlay(
      SYNTHETIC_MAPPING,
      overlay({
        root: [
          {
            kind: 'segment',
            segment: 'HDR',
            elements: [{ position: 1, codes: ['00', 'ZZ'] }],
          },
        ],
      }),
    );

    expect(() => checkCodeListNarrowing(SYNTHETIC_MAPPING, merged, lists)).toThrow(/"ZZ"/);
  });

  it('accepts a base mapping merged with itself', () => {
    expect(() =>
      checkCodeListNarrowing(SYNTHETIC_MAPPING, SYNTHETIC_MAPPING, lists),
    ).not.toThrow();
  });
});

describe('resolveMapping', () => {
  it('attaches code lists and the partner id', () => {
    const resolved = resolveMapping(SYNTHETIC_MAPPING, SYNTHETIC_CODE_LISTS, 'ACME');

    expect(resolved.partner).toBe('ACME');
    expect(resolved.codeLists.get('uom_codes')?.codes).toHaveLength(3);
    expect(resolved.root).toBe(SYNTHETIC_MAPPING.root);
  });

  it('omits the partner key when no partner applies', () => {
    expect('partner' in resolveMapping(SYNTHETIC_MAPPING, SYNTHETIC_CODE_LISTS)).toBe(false);
  });
});
