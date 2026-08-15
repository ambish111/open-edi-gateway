/**
 * Repository tests run against real YAML fixture files on disk — that is the
 * whole point of this layer. The fixtures are synthetic, not a real transaction
 * set: nothing here should need to know what an 850 is.
 */

import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  YamlMappingRepository,
  toMapping,
} from '../../src/adapters/repositories/yaml-mapping.repository';
import { YamlCodeListRepository } from '../../src/adapters/repositories/yaml-code-list.repository';
import { createYamlFileReader } from '../../src/infrastructure/yaml/yaml-file-reader';
import { MappingError } from '../../src/domain/errors/mapping-error';
import { UNBOUNDED, mappingSchema } from '../../src/infrastructure/schema/mapping.schema';
import type {
  LoopDef,
  OverlayLoopDef,
  OverlaySegmentDef,
  SegmentDef,
} from '../../src/domain/entities/mapping';

const FIXTURES = join(__dirname, 'fixtures');
const reader = createYamlFileReader();

function mappingRepository(directory = join(FIXTURES, 'mappings')) {
  return new YamlMappingRepository(reader, { directory, defaultVersion: '000000' });
}

function codeListRepository(directory = join(FIXTURES, 'codelists')) {
  return new YamlCodeListRepository(reader, { directory });
}

function loop(nodes: readonly unknown[], id: string): LoopDef {
  const found = (nodes as LoopDef[]).find((n) => n.kind === 'loop' && n.loop === id);
  if (!found) throw new Error(`no loop ${id}`);
  return found;
}

function segment(nodes: readonly unknown[], tag: string): SegmentDef {
  const found = (nodes as SegmentDef[]).find((n) => n.kind === 'segment' && n.segment === tag);
  if (!found) throw new Error(`no segment ${tag}`);
  return found;
}

describe('YamlMappingRepository: loading a base mapping', () => {
  it('loads a mapping and converts it into the domain shape', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });

    expect(mapping.transactionSet).toBe('XYZ');
    expect(mapping.version).toBe('000000');
    expect(mapping.name).toBe('Synthetic Test Document');
    expect(mapping.root.map((n) => (n.kind === 'loop' ? n.loop : n.segment))).toEqual([
      'HDR',
      'PTY_LOOP',
      'ITEM_LOOP',
      'TLR',
    ]);
  });

  it('gives every node an explicit kind discriminator', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });

    expect(mapping.root.every((n) => n.kind === 'segment' || n.kind === 'loop')).toBe(true);
    expect(loop(mapping.root, 'PTY_LOOP').kind).toBe('loop');
    expect(segment(mapping.root, 'HDR').kind).toBe('segment');
  });

  it('applies X12 defaults for omitted occurrence bounds', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });
    // DSC declares neither minOccurs nor maxOccurs in the fixture.
    const dsc = segment(loop(mapping.root, 'ITEM_LOOP').segments, 'DSC');

    expect(dsc.minOccurs).toBe(0);
    expect(dsc.maxOccurs).toBe(1);
  });

  it('normalises maxOccurs: unbounded to a finite ceiling', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });

    expect(loop(mapping.root, 'ITEM_LOOP').maxOccurs).toBe(UNBOUNDED);
  });

  it('preserves nested loops with their own trigger segments', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });
    const chg = loop(loop(mapping.root, 'ITEM_LOOP').segments, 'CHG_LOOP');

    expect(chg.triggerSegment).toBe('CHG');
    expect(chg.jsonPath).toBe('charges[]');
    expect(segment(chg.segments, 'CHG').elements[0]!.codes).toEqual(['A', 'C']);
  });

  it('carries element attributes through unchanged', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });
    const hdr = segment(mapping.root, 'HDR');

    expect(hdr.elements[0]).toEqual({
      position: 1,
      field: 'purpose_code',
      codesRef: 'purpose_codes',
      required: true,
    });
    expect(hdr.elements[2]).toMatchObject({ type: 'date', format: 'CCYYMMDD' });
    expect(hdr.elements[1]).toMatchObject({ maxLength: 10 });
  });

  it('accepts required_if as an alias for required in conditional rules', async () => {
    const mapping = await mappingRepository().loadMapping({ transactionSet: 'XYZ' });
    const rule = mapping.conditionalRules![0]!;

    expect(rule.id).toBe('blanket-requires-contract-reference');
    expect(rule.then.rule).toBe('required');
    expect(rule.then.condition).toBe('a contract reference');
  });

  it('reports a missing mapping as a MappingError, not a filesystem error', async () => {
    await expect(
      mappingRepository().loadMapping({ transactionSet: 'NOPE' }),
    ).rejects.toThrow(MappingError);
    await expect(
      mappingRepository().loadMapping({ transactionSet: 'NOPE' }),
    ).rejects.toThrow(/No mapping for transaction set "NOPE"/);
  });

  it('requires a version when none is configured', async () => {
    const repository = new YamlMappingRepository(reader, {
      directory: join(FIXTURES, 'mappings'),
    });

    await expect(repository.loadMapping({ transactionSet: 'XYZ' })).rejects.toThrow(
      /No version given/,
    );
    await expect(
      repository.loadMapping({ transactionSet: 'XYZ', version: '000000' }),
    ).resolves.toMatchObject({ transactionSet: 'XYZ' });
  });

  it('lists the mappings it can serve', async () => {
    await expect(mappingRepository().listMappings()).resolves.toEqual([
      { transactionSet: 'XYZ', version: '000000' },
    ]);
  });
});

describe('YamlMappingRepository: rejecting bad YAML', () => {
  async function expectRejection(file: string, pattern: RegExp): Promise<MappingError> {
    const repository = new YamlMappingRepository(reader, {
      directory: FIXTURES,
      defaultVersion: 'bad',
    });
    let thrown: unknown;
    try {
      await repository.loadMapping({ transactionSet: file });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MappingError);
    expect((thrown as MappingError).message).toMatch(pattern);
    return thrown as MappingError;
  }

  it('rejects syntactically invalid YAML with the file name', async () => {
    const error = await expectRejection('malformed', /Invalid YAML/);
    expect(error.reason).toBe('mapping_unreadable');
    expect(error.message).toContain('malformed.yaml');
  });

  it('rejects an unknown key rather than silently ignoring it', async () => {
    const error = await expectRejection('unknown-key', /minOccurrs/);
    expect(error.reason).toBe('mapping_invalid');
  });

  it('rejects a loop with no jsonPath, naming the offending path', async () => {
    const error = await expectRejection('bad-loop', /jsonPath/);
    expect(error.message).toMatch(/root\.0/);
  });

  it('rejects a conditional rule missing the data its rule kind needs', async () => {
    await expectRejection('bad-rule', /rule "in" needs "values"/);
  });

  it('rejects an element declaring both codes and codesRef', async () => {
    await expectRejection('both-codes', /either "codes" or "codesRef"/);
  });

  it('rejects duplicate loop ids within one mapping', async () => {
    const error = await expectRejection('duplicate-loop', /used more than once/);
    expect(error.reason).toBe('duplicate_loop_id');
  });

  it('rejects a schema-valid mapping filed under the wrong transaction set', async () => {
    const error = await expectRejection('mismatch', /declares transaction set "OTHER"/);
    expect(error.reason).toBe('mapping_identity_mismatch');
  });
});

describe('YamlMappingRepository: overlays', () => {
  it('loads a partner overlay into the domain shape', async () => {
    const overlay = await mappingRepository().loadOverlay({ transactionSet: 'XYZ' }, 'ACME');

    expect(overlay).not.toBeNull();
    expect(overlay!.partner).toBe('ACME');
    expect(overlay!.transactionSet).toBe('XYZ');
    expect(overlay!.root!.map((n) => (n.kind === 'loop' ? n.loop : n.segment))).toEqual([
      'PTY_LOOP',
      'HDR',
      'ITEM_LOOP',
    ]);
  });

  it('leaves out keys the overlay does not mention', async () => {
    const overlay = await mappingRepository().loadOverlay({ transactionSet: 'XYZ' }, 'ACME');
    const hdr = overlay!.root!.find((n) => n.kind === 'segment')!;

    expect('minOccurs' in hdr).toBe(false);
    expect('maxOccurs' in hdr).toBe(false);
  });

  it('carries nested overlay loops', async () => {
    const overlay = await mappingRepository().loadOverlay({ transactionSet: 'XYZ' }, 'ACME');
    const items = overlay!.root!.find(
      (n): n is OverlayLoopDef => n.kind === 'loop' && n.loop === 'ITEM_LOOP',
    )!;
    const itm = items.segments![0] as OverlaySegmentDef;

    expect(itm.segment).toBe('ITM');
    expect(itm.elements![0]).toEqual({
      position: 4,
      required: true,
      codesRef: 'acme_uom_codes',
    });
  });

  it('returns null when the partner has no overlay', async () => {
    await expect(
      mappingRepository().loadOverlay({ transactionSet: 'XYZ' }, 'NOBODY'),
    ).resolves.toBeNull();
  });
});

describe('YamlCodeListRepository', () => {
  it('loads code lists from every YAML file in the directory', async () => {
    const lists = await codeListRepository().loadCodeLists();

    expect([...lists.keys()].sort()).toEqual([
      'acme_uom_codes',
      'entity_codes',
      'order_type_codes',
      'purpose_codes',
      'uom_codes',
    ]);
  });

  it('reads both the multi-list and single-list file forms', async () => {
    const lists = await codeListRepository().loadCodeLists();

    expect(lists.get('purpose_codes')!.name).toBe('Transaction Purpose Codes');
    expect(lists.get('uom_codes')!.name).toBe('Unit of Measure Codes');
  });

  it('normalises bare string codes into entries', async () => {
    const lists = await codeListRepository().loadCodeLists();

    expect(lists.get('entity_codes')!.codes).toEqual([
      { code: 'BY' },
      { code: 'ST' },
      { code: 'VN' },
    ]);
    expect(lists.get('purpose_codes')!.codes[0]).toEqual({
      code: '00',
      description: 'Original',
    });
  });

  it('returns an empty registry when the directory does not exist', async () => {
    const lists = await codeListRepository(join(FIXTURES, 'no-such-dir')).loadCodeLists();
    expect(lists.size).toBe(0);
  });

  it('hands out a copy so callers cannot corrupt the cache', async () => {
    const repository = codeListRepository();
    const first = await repository.loadCodeLists();
    first.delete('uom_codes');

    const second = await repository.loadCodeLists();
    expect(second.has('uom_codes')).toBe(true);
  });
});

describe('mapping schema', () => {
  it('accepts the fixture mapping directly', () => {
    const raw = reader.readYaml(join(FIXTURES, 'mappings', '000000', 'XYZ.yaml'));
    expect(mappingSchema.safeParse(raw).success).toBe(true);
  });

  it('rejects a lowercase segment tag', () => {
    const result = mappingSchema.safeParse({
      transactionSet: 'X',
      version: '1',
      name: 'n',
      root: [{ segment: 'hdr', elements: [] }],
    });
    expect(result.success).toBe(false);
  });

  it('converts a validated mapping into the domain shape without a repository', () => {
    const raw = reader.readYaml(join(FIXTURES, 'mappings', '000000', 'XYZ.yaml'));
    const parsed = mappingSchema.parse(raw);
    const mapping = toMapping(parsed);

    expect(mapping.root).toHaveLength(4);
    expect(mapping.root[0]!.kind).toBe('segment');
  });
});
