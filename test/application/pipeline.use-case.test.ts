/**
 * Use-case tests for the parse / project / validate / generate pipeline.
 *
 * Every one of these runs against the synthetic mapping built as plain domain
 * objects — no repository, no YAML, no fixture files.
 */

import { describe, expect, it } from 'vitest';
import { ParseDocumentUseCase } from '../../src/application/use-cases/parse-document.use-case';
import { ProjectDocumentUseCase } from '../../src/application/use-cases/project-document.use-case';
import { ValidateDocumentUseCase } from '../../src/application/use-cases/validate-document.use-case';
import { GenerateValidDocumentUseCase } from '../../src/application/use-cases/generate-valid-document.use-case';
import {
  ALL_DEFECT_KINDS,
  GenerateInvalidDocumentUseCase,
} from '../../src/application/use-cases/generate-invalid-document.use-case';
import type { JsonObject } from '../../src/domain/services/projector';
import {
  SYNTHETIC_MAPPING,
  SYNTHETIC_RESOLVED,
  syntheticDocument,
} from '../domain/fixtures/synthetic-mapping';

const parse = new ParseDocumentUseCase();
const projectDocument = new ProjectDocumentUseCase();
const validateDocument = new ValidateDocumentUseCase();
const generateValid = new GenerateValidDocumentUseCase();
const generateInvalid = new GenerateInvalidDocumentUseCase();

const CONFORMING = syntheticDocument(
  'HDR*00*ORD1*20260813*SA~PTY*BY*Acme~ITM*1*10*4.50*EA~TLR*1~',
);

describe('ParseDocumentUseCase', () => {
  it('parses a document into one AST per matching transaction set', () => {
    const result = parse.execute({ text: CONFORMING, mapping: SYNTHETIC_MAPPING });

    expect(result.structuralErrors).toEqual([]);
    expect(result.transactionSets).toHaveLength(1);
    expect(result.transactionSets[0]!.ast.transactionSet).toBe('XYZ');
    expect(result.transactionSets[0]!.ast.controlNumber).toBe('0001');
  });

  it('returns structural errors instead of throwing', () => {
    const result = parse.execute({
      text: syntheticDocument('ITM*1*10~ZZZ*mystery~'),
      mapping: SYNTHETIC_MAPPING,
    });

    expect(result.transactionSets).toHaveLength(1);
    expect(result.structuralErrors.map((e) => e.rule).sort()).toEqual([
      'missing_required',
      'unexpected_segment',
    ]);
  });

  it('does not throw on input that is not EDI at all', () => {
    const result = parse.execute({ text: 'hello, world', mapping: SYNTHETIC_MAPPING });

    expect(result.transactionSets).toEqual([]);
    expect(result.structuralErrors.some((e) => e.rule === 'malformed')).toBe(true);
  });

  it('reports when the document holds no matching transaction set', () => {
    const other = syntheticDocument('HDR*00*ORD1*20260813~ITM*1*1~').replace(
      'ST*XYZ*',
      'ST*ABC*',
    );
    const result = parse.execute({ text: other, mapping: SYNTHETIC_MAPPING });

    expect(result.transactionSets).toEqual([]);
    expect(result.structuralErrors[0]!.message).toContain('No transaction set matching "XYZ"');
  });

  it('can be told to parse a mismatched transaction set anyway, with a warning', () => {
    const other = syntheticDocument('HDR*00*ORD1*20260813~ITM*1*1~').replace(
      'ST*XYZ*',
      'ST*ABC*',
    );
    const result = parse.execute({
      text: other,
      mapping: SYNTHETIC_MAPPING,
      skipOtherTransactionSets: false,
    });

    expect(result.transactionSets).toHaveLength(1);
    expect(result.structuralErrors[0]!.actual).toBe('ABC');
    expect(result.structuralErrors[0]!.expected).toBe('XYZ');
  });

  it('keeps envelope errors separate from transaction errors', () => {
    const broken = CONFORMING.replace('IEA*1*000000001~', '');
    const result = parse.execute({ text: broken, mapping: SYNTHETIC_MAPPING });

    expect(result.envelopeErrors.length).toBeGreaterThan(0);
    expect(result.transactionSets[0]!.structuralErrors).toEqual([]);
  });
});

describe('ProjectDocumentUseCase', () => {
  it('projects a parsed AST into JSON', () => {
    const parsed = parse.execute({ text: CONFORMING, mapping: SYNTHETIC_MAPPING });
    const result = projectDocument.execute({ ast: parsed.transactionSets[0]!.ast });

    expect(result.transactionSet).toBe('XYZ');
    expect(result.controlNumber).toBe('0001');
    expect(result.json).toEqual({
      header: {
        purpose_code: '00',
        order_number: 'ORD1',
        order_date: '20260813',
        order_type_code: 'SA',
        parties: [{ entity_code: 'BY', name: 'Acme' }],
      },
      line_items: [{ line_number: 1, quantity: 10, unit_price: 4.5, uom: 'EA' }],
      trailer: { line_count: 1 },
    });
  });

  it('passes projection options through', () => {
    const parsed = parse.execute({ text: CONFORMING, mapping: SYNTHETIC_MAPPING });
    const result = projectDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      options: { coerceTypes: false },
    });

    expect((result.json.line_items as JsonObject[])[0]!.quantity).toBe('10');
  });
});

describe('ValidateDocumentUseCase', () => {
  it('validates a parsed AST', () => {
    const parsed = parse.execute({ text: CONFORMING, mapping: SYNTHETIC_MAPPING });
    const result = validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: SYNTHETIC_RESOLVED,
    });

    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
    expect(result.json.header).toBeDefined();
  });

  it('validates already-projected JSON with no AST at all', () => {
    const result = validateDocument.execute({
      json: {
        header: { purpose_code: 'ZZ', order_number: 'X', order_date: '20260813' },
        line_items: [{ line_number: 1, quantity: 1 }],
      },
      mapping: SYNTHETIC_RESOLVED,
    });

    expect(result.valid).toBe(false);
    expect(result.errors[0]!.rule).toBe('code_list');
  });

  it('separates warnings from errors', () => {
    const mapping = {
      ...SYNTHETIC_RESOLVED,
      conditionalRules: [
        {
          id: 'soft',
          severity: 'warning' as const,
          if: { path: 'header.purpose_code', equals: '00' },
          then: { path: 'header.absent', rule: 'required' as const },
        },
      ],
    };
    const parsed = parse.execute({ text: CONFORMING, mapping: SYNTHETIC_MAPPING });
    const result = validateDocument.execute({ ast: parsed.transactionSets[0]!.ast, mapping });

    expect(result.warningCount).toBe(1);
    expect(result.errorCount).toBe(0);
    expect(result.valid).toBe(true);
  });
});

describe('GenerateValidDocumentUseCase', () => {
  it('generates a document that survives parse -> project -> validate with no errors', () => {
    const generated = generateValid.execute({ mapping: SYNTHETIC_RESOLVED });

    const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });
    expect(parsed.structuralErrors).toEqual([]);

    const validated = validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: SYNTHETIC_RESOLVED,
    });
    expect(validated.errors).toEqual([]);
  });

  it('round-trips with optional structures included too', () => {
    const generated = generateValid.execute({
      mapping: SYNTHETIC_RESOLVED,
      generate: { includeOptional: true, includeOptionalElements: true, loopIterations: 2 },
    });

    const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });
    expect(parsed.structuralErrors).toEqual([]);

    const validated = validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: SYNTHETIC_RESOLVED,
    });
    expect(validated.errors).toEqual([]);
    expect((validated.json.line_items as unknown[])).toHaveLength(2);
  });

  it('round-trips through non-default delimiters', () => {
    const delimiters = { element: '|', component: '>', segment: "'", repetition: '^' };
    const generated = generateValid.execute({
      mapping: SYNTHETIC_RESOLVED,
      envelope: { delimiters },
    });

    expect(generated.text).toContain("|");
    const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });
    expect(parsed.envelope.delimiters.element).toBe('|');
    expect(parsed.structuralErrors).toEqual([]);
  });

  it('can emit the body without an envelope', () => {
    const generated = generateValid.execute({
      mapping: SYNTHETIC_RESOLVED,
      withoutEnvelope: true,
    });

    expect(generated.text.startsWith('HDR')).toBe(true);
    expect(generated.text).not.toContain('ISA');
  });

  it('uses the mapping’s functional code in the group header', () => {
    const generated = generateValid.execute({
      mapping: { ...SYNTHETIC_RESOLVED, functionalCode: 'QQ' },
    });

    expect(generated.text).toContain('GS*QQ*');
  });
});

describe('GenerateInvalidDocumentUseCase', () => {
  it('produces a document the engine actually rejects', () => {
    const generated = generateInvalid.execute({ mapping: SYNTHETIC_RESOLVED });
    expect(generated.defects.length).toBeGreaterThan(0);

    const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });
    const validated = validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: SYNTHETIC_RESOLVED,
    });

    expect(validated.valid).toBe(false);
  });

  it('reports which defect landed where', () => {
    const generated = generateInvalid.execute({
      mapping: SYNTHETIC_RESOLVED,
      defects: ['invalid_code'],
    });

    expect(generated.defects).toHaveLength(1);
    expect(generated.defects[0]).toMatchObject({
      kind: 'invalid_code',
      segmentTag: 'HDR',
      field: 'purpose_code',
    });

    const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });
    const validated = validateDocument.execute({
      ast: parsed.transactionSets[0]!.ast,
      mapping: SYNTHETIC_RESOLVED,
    });
    expect(validated.errors.some((e) => e.rule === 'code_list')).toBe(true);
  });

  it('produces structural defects the parser catches, without crashing', () => {
    for (const kind of [
      'missing_required_segment',
      'too_many_occurrences',
      'unexpected_segment',
      'out_of_order_segment',
    ] as const) {
      const generated = generateInvalid.execute({
        mapping: SYNTHETIC_RESOLVED,
        defects: [kind],
        generate: { includeOptional: true },
      });
      const parsed = parse.execute({ text: generated.text, mapping: SYNTHETIC_MAPPING });

      expect(generated.defects, kind).toHaveLength(1);
      expect(parsed.structuralErrors.length, kind).toBeGreaterThan(0);
    }
  });

  it('injects every defect kind it can place, and says which it skipped', () => {
    const generated = generateInvalid.execute({
      mapping: SYNTHETIC_RESOLVED,
      defects: ALL_DEFECT_KINDS,
      generate: { includeOptional: true, includeOptionalElements: true },
    });

    // Every requested kind should find somewhere to land in this mapping.
    expect(generated.defects.map((d) => d.kind).sort()).toEqual([...ALL_DEFECT_KINDS].sort());
  });

  it('skips a defect with nowhere to land rather than faking it', () => {
    const noCodes = {
      ...SYNTHETIC_RESOLVED,
      codeLists: new Map(),
      root: [
        {
          kind: 'segment' as const,
          segment: 'AAA',
          minOccurs: 1,
          maxOccurs: 1,
          jsonPath: 'header',
          elements: [{ position: 1, field: 'x', type: 'string' as const }],
        },
      ],
    };

    const generated = generateInvalid.execute({
      mapping: noCodes,
      defects: ['invalid_code', 'invalid_type'],
    });

    expect(generated.defects).toEqual([]);
  });
});
