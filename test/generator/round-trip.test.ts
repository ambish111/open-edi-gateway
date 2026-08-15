/**
 * Generator tests against the real 850 mapping, wired through the container.
 *
 * The round-trip is the strongest single check in the suite: generate a
 * document from a mapping, parse it back, project it, validate it, and expect
 * nothing. It exercises the tokenizer, envelope parser, AST builder, projector,
 * validator, serializer and generator against each other — a disagreement
 * anywhere shows up here.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { createContainer, type Container } from '../../src/infrastructure/di/container';
import { ALL_DEFECT_KINDS } from '../../src/application/use-cases/generate-invalid-document.use-case';
import type { ResolvedMapping } from '../../src/domain/entities/mapping';
import type { JsonObject } from '../../src/domain/services/projector';

const ROOT = join(__dirname, '..', '..');

let container: Container;
let mapping: ResolvedMapping;

beforeAll(async () => {
  container = createContainer({
    mappingsDirectory: join(ROOT, 'mappings'),
    codeListsDirectory: join(ROOT, 'codelists'),
  });
  mapping = await container.loadResolvedMapping.execute({ transactionSet: '850' });
});

/** Runs generated text back through parse -> project -> validate. */
function roundTrip(text: string) {
  const parsed = container.parseDocument.execute({ text, mapping });
  const first = parsed.transactionSets[0];
  const validated = first
    ? container.validateDocument.execute({ ast: first.ast, mapping })
    : undefined;
  return { parsed, validated };
}

describe('generate-valid against the real 850 mapping', () => {
  it('generates a minimal document that round-trips with zero errors', () => {
    const { text } = container.generateValidDocument.execute({ mapping });
    const { parsed, validated } = roundTrip(text);

    expect(parsed.structuralErrors).toEqual([]);
    expect(validated!.errors).toEqual([]);
    expect(validated!.valid).toBe(true);
  });

  it('generates a full document with every optional structure, and still round-trips', () => {
    const { text } = container.generateValidDocument.execute({
      mapping,
      generate: { includeOptional: true, includeOptionalElements: true, loopIterations: 2 },
    });
    const { parsed, validated } = roundTrip(text);

    expect(parsed.structuralErrors).toEqual([]);
    expect(validated!.errors).toEqual([]);
  });

  it('produces the transaction set and functional code the mapping declares', () => {
    const { text } = container.generateValidDocument.execute({ mapping });

    expect(text).toContain('ST*850*');
    expect(text).toContain('GS*PO*');
    expect(text).toContain('*004010~');
  });

  it('round-trips through non-default delimiters', () => {
    const { text } = container.generateValidDocument.execute({
      mapping,
      envelope: {
        delimiters: { element: '|', component: '>', segment: "'", repetition: '^' },
      },
    });
    const { parsed, validated } = roundTrip(text);

    expect(parsed.envelope.delimiters).toMatchObject({ element: '|', segment: "'" });
    expect(parsed.structuralErrors).toEqual([]);
    expect(validated!.errors).toEqual([]);
  });

  it('round-trips when segments are separated by newlines', () => {
    const { text } = container.generateValidDocument.execute({
      mapping,
      serialize: { lineBreaks: true },
    });
    expect(text).toContain('\n');

    const { parsed, validated } = roundTrip(text);
    expect(parsed.structuralErrors).toEqual([]);
    expect(validated!.errors).toEqual([]);
  });

  it('honours envelope options', () => {
    const { text } = container.generateValidDocument.execute({
      mapping,
      envelope: {
        senderId: 'MYCOMPANY',
        receiverId: 'PARTNER',
        date: '20260813',
        time: '1430',
        interchangeControlNumber: '000000042',
      },
    });
    const { parsed } = roundTrip(text);
    const interchange = parsed.envelope.interchanges[0]!;

    expect(interchange.senderId).toBe('MYCOMPANY');
    expect(interchange.receiverId).toBe('PARTNER');
    expect(interchange.controlNumber).toBe('000000042');
    expect(parsed.structuralErrors).toEqual([]);
  });

  it('projects the generated document into the shape the mapping describes', () => {
    const { text } = container.generateValidDocument.execute({
      mapping,
      generate: { includeOptional: true, includeOptionalElements: true },
    });
    const { parsed } = roundTrip(text);
    const json = container.projectDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
    }).json;

    expect(json.header).toBeDefined();
    expect(Array.isArray(json.line_items)).toBe(true);
    const item = (json.line_items as JsonObject[])[0]!;
    expect(item.unit_of_measure).toBeDefined();
    expect(Array.isArray(item.allowances_charges)).toBe(true);
    expect((json.header as JsonObject).parties).toBeDefined();
  });

  it('round-trips a partner-tightened mapping too', async () => {
    const acme = await container.loadResolvedMapping.execute({
      transactionSet: '850',
      partner: 'ACME',
    });
    const { text } = container.generateValidDocument.execute({
      mapping: acme,
      generate: { includeOptional: true, includeOptionalElements: true },
    });

    const parsed = container.parseDocument.execute({ text, mapping: acme });
    const validated = container.validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: acme,
    });

    expect(parsed.structuralErrors).toEqual([]);
    expect(validated.errors).toEqual([]);
  });

  it('a document generated for a tightened mapping also satisfies the base mapping', async () => {
    // This is the whole point of "overlays may only tighten".
    const acme = await container.loadResolvedMapping.execute({
      transactionSet: '850',
      partner: 'ACME',
    });
    const { text } = container.generateValidDocument.execute({
      mapping: acme,
      generate: { includeOptional: true, includeOptionalElements: true },
    });

    const { parsed, validated } = roundTrip(text);
    expect(parsed.structuralErrors).toEqual([]);
    expect(validated!.errors).toEqual([]);
  });
});

describe('generate-invalid against the real 850 mapping', () => {
  it('produces a document the engine rejects, and says why', () => {
    const generated = container.generateInvalidDocument.execute({ mapping });
    const { parsed, validated } = roundTrip(generated.text);

    expect(generated.defects.length).toBeGreaterThan(0);
    expect(parsed.structuralErrors.length + validated!.errors.length).toBeGreaterThan(0);
    expect(validated!.valid).toBe(false);
  });

  it('each content defect surfaces as the matching validation rule', () => {
    const expected: Record<string, string> = {
      missing_required_element: 'required',
      invalid_code: 'code_list',
      invalid_type: 'type',
      invalid_format: 'format',
      too_long: 'length',
    };

    for (const [defect, rule] of Object.entries(expected)) {
      const generated = container.generateInvalidDocument.execute({
        mapping,
        defects: [defect as never],
        generate: { includeOptional: true, includeOptionalElements: true },
      });
      expect(generated.defects, defect).toHaveLength(1);

      const { validated } = roundTrip(generated.text);
      expect(
        validated!.errors.map((e) => e.rule),
        `${defect} should produce a "${rule}" error`,
      ).toContain(rule);
    }
  });

  it('each structural defect surfaces as a parse error', () => {
    const expected: Record<string, string> = {
      missing_required_segment: 'missing_required',
      too_many_occurrences: 'occurs_max',
      unexpected_segment: 'unexpected_segment',
      out_of_order_segment: 'order',
    };

    for (const [defect, rule] of Object.entries(expected)) {
      const generated = container.generateInvalidDocument.execute({
        mapping,
        defects: [defect as never],
        generate: { includeOptional: true, includeOptionalElements: true },
      });
      expect(generated.defects, defect).toHaveLength(1);

      const { parsed } = roundTrip(generated.text);
      expect(
        parsed.structuralErrors.map((e) => e.rule),
        `${defect} should produce a "${rule}" error`,
      ).toContain(rule);
    }
  });

  it('never crashes, whatever combination of defects is requested', () => {
    const generated = container.generateInvalidDocument.execute({
      mapping,
      defects: ALL_DEFECT_KINDS,
      generate: { includeOptional: true, includeOptionalElements: true },
    });

    expect(() => roundTrip(generated.text)).not.toThrow();
    const { parsed, validated } = roundTrip(generated.text);
    expect(parsed.structuralErrors.length).toBeGreaterThan(0);
    expect(validated!.errors.length).toBeGreaterThan(0);
  });

  it('reports where each defect landed', () => {
    const generated = container.generateInvalidDocument.execute({
      mapping,
      defects: ['invalid_code'],
    });

    expect(generated.defects[0]).toMatchObject({
      kind: 'invalid_code',
      segmentTag: 'BEG',
      field: 'transaction_purpose_code',
      elementPosition: 1,
    });
  });
});

describe('conditional rules on the real 850 mapping', () => {
  function validateJson(json: JsonObject) {
    return container.validateDocument.execute({ json, mapping });
  }

  const baseHeader = {
    transaction_purpose_code: '00',
    purchase_order_type_code: 'SA',
    purchase_order_number: 'PO-1',
    date: '20260813',
  };
  const baseItem = { quantity: 1, unit_of_measure: 'EA' };

  it('accepts a conforming document', () => {
    expect(validateJson({ header: baseHeader, line_items: [baseItem] }).errors).toEqual([]);
  });

  it('requires a contract reference on a blanket order', () => {
    const result = validateJson({
      header: { ...baseHeader, purchase_order_type_code: 'BK' },
      line_items: [baseItem],
    });

    expect(result.errors.map((e) => e.ruleId)).toContain('blanket-po-requires-contract-ref');
    expect(result.errors[0]!.message).toContain("qualifier == 'CT'");
  });

  it('is satisfied by a contract reference among several references', () => {
    const result = validateJson({
      header: {
        ...baseHeader,
        purchase_order_type_code: 'BK',
        references: [{ qualifier: 'CO', reference_id: 'A' }, { qualifier: 'CT', reference_id: 'C-1' }],
      },
      line_items: [baseItem],
    });

    expect(result.errors).toEqual([]);
  });

  it('requires a ship-to party on a dropship order', () => {
    const result = validateJson({
      header: {
        ...baseHeader,
        purchase_order_type_code: 'DS',
        parties: [{ entity_code: 'BY', name: 'Buyer' }],
      },
      line_items: [baseItem],
    });

    expect(result.errors.map((e) => e.ruleId)).toContain('dropship-requires-ship-to-party');
  });

  it('applies the wildcard line-item rule to the offending line only', () => {
    const result = validateJson({
      header: baseHeader,
      line_items: [
        { quantity: 1, unit_of_measure: 'EA', unit_price: 5 },
        { quantity: 2, unit_price: 7 },
      ],
    });

    const conditional = result.errors.filter((e) => e.rule === 'conditional');
    expect(conditional).toHaveLength(1);
    expect(conditional[0]!.path).toBe('line_items[1].unit_of_measure');
    expect(conditional[0]!.ruleId).toBe('priced-line-requires-unit-of-measure');
  });

  it('applies a doubly-nested wildcard rule to the offending charge only', () => {
    const result = validateJson({
      header: baseHeader,
      line_items: [
        {
          ...baseItem,
          allowances_charges: [
            { indicator: 'C', amount: 10 },
            { indicator: 'A' },
          ],
        },
      ],
    });

    const conditional = result.errors.filter((e) => e.ruleId === 'charge-requires-amount');
    expect(conditional).toHaveLength(1);
    expect(conditional[0]!.path).toBe('line_items[0].allowances_charges[1].amount');
  });

  it('reports a soft rule as a warning that does not fail the document', () => {
    const result = validateJson({
      header: { ...baseHeader, transaction_purpose_code: '01' },
      line_items: [baseItem],
    });

    expect(result.warningCount).toBe(1);
    expect(result.errorCount).toBe(0);
    expect(result.valid).toBe(true);
    expect(result.errors[0]!.ruleId).toBe('cancellation-should-reference-original');
  });
});
