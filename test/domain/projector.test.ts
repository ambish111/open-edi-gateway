import { describe, expect, it } from 'vitest';
import { buildAST } from '../../src/domain/services/ast-builder';
import { project, readElement } from '../../src/domain/services/projector';
import { tokenize } from '../../src/domain/services/tokenizer';
import type { MappingDef } from '../../src/domain/entities/mapping';
import { SYNTHETIC_MAPPING } from './fixtures/synthetic-mapping';

function projectEdi(
  edi: string,
  options?: Parameters<typeof project>[1],
  mapping: MappingDef = SYNTHETIC_MAPPING,
) {
  const segments = tokenize(edi, { headerTag: 'ISA' }).segments;
  const { ast } = buildAST(segments, mapping, {
    transactionSet: mapping.transactionSet,
    controlNumber: '0001',
  });
  return project(ast, options);
}

describe('projector', () => {
  it('projects a full document into the shape the jsonPaths describe', () => {
    const json = projectEdi(
      [
        'HDR*00*ORD1*20260813*SA~',
        'PTY*BY*Acme Corp~',
        'ADR*1 Main St~',
        'ADR*Suite 400~',
        'PTY*ST*Acme Warehouse~',
        'ITM*1*10*4.50*EA~',
        'DSC*Blue widget~',
        'CHG*A*5.00~',
        'CMT*volume discount~',
        'CHG*C*2.50~',
        'ITM*2*3*99.99*CA~',
        'TLR*2~',
      ].join(''),
    );

    expect(json).toEqual({
      header: {
        purpose_code: '00',
        order_number: 'ORD1',
        order_date: '20260813',
        order_type_code: 'SA',
        parties: [
          {
            entity_code: 'BY',
            name: 'Acme Corp',
            address_lines: [{ line: '1 Main St' }, { line: 'Suite 400' }],
          },
          { entity_code: 'ST', name: 'Acme Warehouse' },
        ],
      },
      line_items: [
        {
          line_number: 1,
          quantity: 10,
          unit_price: 4.5,
          uom: 'EA',
          description: 'Blue widget',
          charges: [
            { indicator: 'A', amount: 5, comment: 'volume discount' },
            { indicator: 'C', amount: 2.5 },
          ],
        },
        { line_number: 2, quantity: 3, unit_price: 99.99, uom: 'CA' },
      ],
      trailer: { line_count: 2 },
    });
  });

  it('nests a loop array under an object another segment also writes to', () => {
    // `header.parties[]` and `header` share the `header` object.
    const json = projectEdi('HDR*00*ORD1*20260813~PTY*BY~ITM*1*1~');
    const header = json.header as Record<string, unknown>;

    expect(header.order_number).toBe('ORD1');
    expect(header.parties).toEqual([{ entity_code: 'BY' }]);
  });

  it('omits empty elements by default', () => {
    const json = projectEdi('HDR*00*ORD1*20260813**~ITM*1*1~');

    expect(json.header).toEqual({
      purpose_code: '00',
      order_number: 'ORD1',
      order_date: '20260813',
    });
    expect(Object.keys(json.header as object)).not.toContain('order_type_code');
  });

  it('keeps empty elements when asked to', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1*1~', { includeEmpty: true });

    expect((json.header as Record<string, unknown>).order_type_code).toBe('');
  });

  it('coerces number and integer elements, leaving strings alone', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*7*2.5*10.00*EA~');
    const item = (json.line_items as Record<string, unknown>[])[0]!;

    expect(item.line_number).toBe(7);
    expect(item.quantity).toBe(2.5);
    expect(item.unit_price).toBe(10);
    expect(item.uom).toBe('EA');
    expect(json.header).toMatchObject({ order_number: 'ORD1' });
  });

  it('leaves a non-numeric value in a numeric element as a string', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1*NOTANUMBER~');
    const item = (json.line_items as Record<string, unknown>[])[0]!;

    expect(item.quantity).toBe('NOTANUMBER');
  });

  it('leaves a decimal in an integer element as a string', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1.5*10~');
    const item = (json.line_items as Record<string, unknown>[])[0]!;

    expect(item.line_number).toBe('1.5');
  });

  it('keeps every value a string when coercion is off', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1*10*4.50~', { coerceTypes: false });
    const item = (json.line_items as Record<string, unknown>[])[0]!;

    expect(item.line_number).toBe('1');
    expect(item.unit_price).toBe('4.50');
  });

  it('omits absent optional structures entirely', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1*10~');

    expect(Object.keys(json)).toEqual(['header', 'line_items']);
    expect((json.header as Record<string, unknown>).parties).toBeUndefined();
    expect((json.line_items as Record<string, unknown>[])[0]!.charges).toBeUndefined();
  });

  it('keeps loop iterations in document order', () => {
    const json = projectEdi('HDR*00*ORD1*20260813~ITM*1*1~ITM*2*2~ITM*3*3~');

    expect((json.line_items as Record<string, unknown>[]).map((i) => i.line_number)).toEqual([
      1, 2, 3,
    ]);
  });

  it('reads a component of a composite element', () => {
    const mapping: MappingDef = {
      transactionSet: 'XYZ',
      version: '000000',
      name: 'Composite',
      root: [
        {
          kind: 'segment',
          segment: 'CMP',
          minOccurs: 1,
          maxOccurs: 1,
          jsonPath: 'header',
          elements: [
            { position: 1, component: 1, field: 'qualifier', type: 'string' },
            { position: 1, component: 2, field: 'code', type: 'string' },
            { position: 2, field: 'plain', type: 'string' },
          ],
        },
      ],
    };

    const json = projectEdi('CMP*VN:ABC123*other~', {}, mapping);
    expect(json.header).toEqual({ qualifier: 'VN', code: 'ABC123', plain: 'other' });
  });

  it('projects an empty AST as an empty object', () => {
    expect(projectEdi('')).toEqual({});
  });
});

describe('readElement', () => {
  const segment = tokenize('SEG*a*b:c~', { headerTag: 'ISA' }).segments[0]!;

  it('reads a whole element by position', () => {
    expect(readElement(segment, { position: 1, field: 'x' })).toBe('a');
  });

  it('reads a component by position and component index', () => {
    expect(readElement(segment, { position: 2, component: 2, field: 'x' })).toBe('c');
  });

  it('treats a non-composite element as its own first component', () => {
    expect(readElement(segment, { position: 1, component: 1, field: 'x' })).toBe('a');
    expect(readElement(segment, { position: 1, component: 2, field: 'x' })).toBe('');
  });

  it('returns an empty string for a position past the end of the segment', () => {
    expect(readElement(segment, { position: 12, field: 'x' })).toBe('');
  });
});
