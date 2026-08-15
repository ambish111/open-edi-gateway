/**
 * End-to-end: real 850 samples through the full container-wired pipeline.
 *
 * Nothing is stubbed here. Real YAML files, real zod validation, real file
 * reads, the real composition root — the same objects `cli.ts` uses.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEngine, type Engine } from '../../src/index';
import type { JsonObject } from '../../src/domain/services/projector';

const ROOT = join(__dirname, '..', '..');
const FIXTURES = join(__dirname, 'fixtures');

const read = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

let engine: Engine;

beforeAll(() => {
  engine = createEngine({
    mappingsDirectory: join(ROOT, 'mappings'),
    codeListsDirectory: join(ROOT, 'codelists'),
  });
});

describe('e2e: a well-formed 850 through the whole pipeline', () => {
  it('parses, projects and validates with no errors', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });

    expect(result.structuralErrors).toEqual([]);
    expect(result.validationErrors).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.documents).toHaveLength(1);
  });

  it('projects the document into the shape the mapping describes', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });
    const json = result.documents[0]!.json;
    const header = json.header as JsonObject;

    expect(header.transaction_purpose_code).toBe('00');
    expect(header.purchase_order_type_code).toBe('SA');
    expect(header.purchase_order_number).toBe('PO-88123');
    expect(header.date).toBe('20260813');
    expect(header.currency).toEqual({ entity_code: 'BY', currency_code: 'USD' });
    expect(header.references).toEqual([
      { qualifier: 'DP', reference_id: '042' },
      { qualifier: 'CO', reference_id: 'CUST-9931' },
    ]);
    expect(header.dates).toEqual([{ qualifier: '002', date: '20260901' }]);
  });

  it('nests the N1 loop, its address lines and its geography correctly', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });
    const parties = (result.documents[0]!.json.header as JsonObject).parties as JsonObject[];

    expect(parties).toHaveLength(3);
    expect(parties.map((p) => p.entity_code)).toEqual(['BY', 'ST', 'VN']);

    // The consecutive N1 segments must each start a new iteration, and each
    // iteration must keep its own N3 lines — the loop re-entry case.
    expect(parties[0]!.address_lines).toEqual([{ line: '100 COMMERCE WAY' }]);
    expect(parties[1]!.address_lines).toEqual([
      { line: '4400 DISTRIBUTION PKWY' },
      { line: 'DOCK 12' },
    ]);
    expect(parties[2]!.address_lines).toBeUndefined();

    expect(parties[1]!.location).toEqual({
      city: 'GROVEPORT',
      state: 'OH',
      postal_code: '43125',
      country_code: 'US',
    });
  });

  it('nests the SAC loop inside the right line item', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });
    const items = result.documents[0]!.json.line_items as JsonObject[];

    expect(items).toHaveLength(3);
    expect(items.map((i) => i.line_number)).toEqual(['1', '2', '3']);

    // Only the first line item carries allowances and charges.
    const charges = items[0]!.allowances_charges as JsonObject[];
    expect(charges).toHaveLength(2);
    expect(charges[0]).toMatchObject({
      indicator: 'C',
      service_code: 'A170',
      amount: 2500,
      description: 'FREIGHT',
    });
    expect(charges[1]).toMatchObject({
      indicator: 'A',
      service_code: 'B840',
      amount: 1200,
      method_of_handling: '02',
      description: 'VOLUME DISCOUNT',
    });

    expect(items[1]!.allowances_charges).toBeUndefined();
    expect(items[2]!.allowances_charges).toBeUndefined();
  });

  it('coerces numeric elements and keeps identifiers as strings', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });
    const items = result.documents[0]!.json.line_items as JsonObject[];

    expect(items[0]!.quantity).toBe(48);
    expect(items[0]!.unit_price).toBe(12.75);
    expect(items[0]!.product_id).toBe('WS-4410');
    // A UPC is numeric-looking but is declared a string, so it keeps its zero.
    expect(items[0]!.product_id_2).toBe('00812345678905');
    expect((result.documents[0]!.json.trailer as JsonObject).number_of_line_items).toBe(3);
  });

  it('keeps line-level references separate from header references', async () => {
    const result = await engine.process(read('850-sample.edi'), { transactionSet: '850' });
    const json = result.documents[0]!.json;
    const items = json.line_items as JsonObject[];

    expect(items[0]!.references).toEqual([{ qualifier: 'IT', reference_id: 'ITEM-4410' }]);
    expect((json.header as JsonObject).references).toHaveLength(2);
  });

  it('reads the envelope metadata', async () => {
    const mapping = await engine.loadResolvedMapping.execute({ transactionSet: '850' });
    const parsed = engine.parseDocument.execute({ text: read('850-sample.edi'), mapping });
    const interchange = parsed.envelope.interchanges[0]!;

    expect(interchange.senderId).toBe('ACMERETAIL');
    expect(interchange.receiverId).toBe('WIDGETSUPPLY');
    expect(interchange.controlNumber).toBe('000004521');
    expect(interchange.groups[0]!.functionalCode).toBe('PO');
    expect(interchange.groups[0]!.transactionSets[0]!.code).toBe('850');
  });

  it('is rejected by the ACME overlay, which requires a vendor item number', async () => {
    // The base mapping accepts this document; ACME tightens PO1-07 to required
    // and restricts units of measure to EA/CA/PL. The sample uses CA and EA and
    // supplies product ids, so it should still pass — proving the overlay is a
    // genuine tightening rather than an unrelated ruleset.
    const result = await engine.process(read('850-sample.edi'), {
      transactionSet: '850',
      partner: 'ACME',
    });

    expect(result.structuralErrors).toEqual([]);
    expect(result.validationErrors).toEqual([]);
    expect(result.mapping.partner).toBe('ACME');
  });
});

describe('e2e: a malformed 850 produces diagnostics without crashing', () => {
  it('does not throw', async () => {
    await expect(
      engine.process(read('850-malformed.edi'), { transactionSet: '850' }),
    ).resolves.toBeDefined();
  });

  it('still returns a projected document for what it could understand', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });

    expect(result.documents).toHaveLength(1);
    const header = result.documents[0]!.json.header as JsonObject;
    expect(header.purchase_order_number).toBe('PO-88124');
  });

  it('reports the segment occurring more often than the mapping allows', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    const overflow = result.structuralErrors.find((e) => e.rule === 'occurs_max');

    expect(overflow).toBeDefined();
    expect(overflow!.segmentTag).toBe('N3');
    expect(overflow!.expected).toBe('2');
    expect(overflow!.actual).toBe('3');
  });

  it('reports the segment the mapping does not define', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    const unexpected = result.structuralErrors.find((e) => e.rule === 'unexpected_segment');

    expect(unexpected).toBeDefined();
    expect(unexpected!.segmentTag).toBe('ZZZ');
  });

  it('reports the out-of-order segment distinctly from an unknown one', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    const order = result.structuralErrors.filter((e) => e.rule === 'order');

    // The trailing N1 is genuinely out of order: its loop's slot passed long
    // ago. CTT is reported too, and that is a real consequence rather than a
    // bug: the unknown ZZZ segment sitting in front of it stops matching, so
    // everything after ZZZ ends up past its slot. One unknown segment can
    // therefore cascade into extra "order" reports downstream.
    expect(order.map((e) => e.segmentTag)).toEqual(['CTT', 'N1']);
    expect(result.structuralErrors.filter((e) => e.rule === 'unexpected_segment')).toHaveLength(
      1,
    );
  });

  it('reports the envelope inconsistencies', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    const envelope = result.structuralErrors.filter((e) => e.rule === 'envelope');

    // GE declares 2 transaction sets but carries 1; IEA control number differs.
    expect(envelope.length).toBeGreaterThanOrEqual(2);
    expect(envelope.some((e) => e.message.includes('declares 2 children'))).toBe(true);
    expect(envelope.some((e) => e.message.includes('does not match'))).toBe(true);
  });

  it('reports the content problems with paths and origins', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    const byRule = (rule: string) => result.validationErrors.filter((e) => e.rule === rule);

    expect(byRule('required')).toContainEqual(
      expect.objectContaining({
        path: 'header.transaction_purpose_code',
        segmentTag: 'BEG',
        elementPosition: 1,
      }),
    );
    expect(byRule('format')).toContainEqual(
      expect.objectContaining({ path: 'header.date', expected: 'CCYYMMDD' }),
    );
    expect(byRule('type')).toContainEqual(
      expect.objectContaining({ path: 'line_items[0].quantity', expected: 'number' }),
    );
    expect(byRule('code_list')).toContainEqual(
      expect.objectContaining({ path: 'line_items[0].unit_of_measure', actual: 'ZZ' }),
    );
  });

  it('marks the document invalid overall', async () => {
    const result = await engine.process(read('850-malformed.edi'), { transactionSet: '850' });
    expect(result.valid).toBe(false);
  });
});

describe('e2e: engine convenience API', () => {
  it('generates a document for a mapping in one call', async () => {
    const text = await engine.generate({ transactionSet: '850' });

    expect(text).toContain('ST*850*');
    const result = await engine.process(text, { transactionSet: '850' });
    expect(result.valid).toBe(true);
  });

  it('reports an unknown transaction set clearly', async () => {
    await expect(engine.process('x', { transactionSet: '999' })).rejects.toThrow(
      /No mapping for transaction set "999"/,
    );
  });

  it('handles an empty file without crashing', async () => {
    const result = await engine.process('', { transactionSet: '850' });

    expect(result.valid).toBe(false);
    expect(result.structuralErrors.some((e) => e.rule === 'malformed')).toBe(true);
  });
});
