import { describe, expect, it } from 'vitest';
import { resolvePath, validate } from '../../src/domain/services/validator';
import type { JsonObject } from '../../src/domain/services/projector';
import type { ConditionalRule, ResolvedMapping } from '../../src/domain/entities/mapping';
import { SYNTHETIC_RESOLVED } from './fixtures/synthetic-mapping';

/** A projected document that satisfies every element rule. */
function validDocument(): JsonObject {
  return {
    header: {
      purpose_code: '00',
      order_number: 'ORD1',
      order_date: '20260813',
      order_type_code: 'SA',
      parties: [{ entity_code: 'BY', name: 'Acme', address_lines: [{ line: '1 Main St' }] }],
    },
    line_items: [
      { line_number: 1, quantity: 10, unit_price: 4.5, uom: 'EA' },
      { line_number: 2, quantity: 5, uom: 'CA', charges: [{ indicator: 'A', amount: 2 }] },
    ],
    trailer: { line_count: 2 },
  };
}

function withRules(rules: ConditionalRule[]): ResolvedMapping {
  return { ...SYNTHETIC_RESOLVED, conditionalRules: rules };
}

describe('resolvePath', () => {
  const doc = validDocument();

  it('resolves a plain nested path', () => {
    expect(resolvePath(doc, 'header.order_number')).toEqual([
      { path: 'header.order_number', value: 'ORD1', present: true },
    ]);
  });

  it('fans a wildcard out over every array element, with real indices', () => {
    expect(resolvePath(doc, 'line_items[*].line_number').map((m) => m.path)).toEqual([
      'line_items[0].line_number',
      'line_items[1].line_number',
    ]);
  });

  it('resolves an explicit array index', () => {
    expect(resolvePath(doc, 'line_items[1].uom')[0]).toEqual({
      path: 'line_items[1].uom',
      value: 'CA',
      present: true,
    });
  });

  it('resolves nested wildcards', () => {
    expect(resolvePath(doc, 'line_items[*].charges[*].indicator').map((m) => m.path)).toEqual([
      'line_items[0].charges[*].indicator',
      'line_items[1].charges[0].indicator',
    ]);
  });

  it('reports a missing key as not present rather than throwing', () => {
    expect(resolvePath(doc, 'header.nope.deeper')).toEqual([
      { path: 'header.nope.deeper', value: undefined, present: false },
    ]);
  });

  it('reports an empty array as a single non-present match', () => {
    expect(resolvePath({ items: [] }, 'items[*].x')).toEqual([
      { path: 'items[*].x', value: undefined, present: false },
    ]);
  });
});

describe('validator: element rules', () => {
  it('returns no errors for a conforming document', () => {
    expect(validate(validDocument(), SYNTHETIC_RESOLVED)).toEqual([]);
  });

  it('reports a missing required element with its full path and origin', () => {
    const doc = validDocument();
    delete (doc.header as JsonObject).order_number;

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      rule: 'required',
      path: 'header.order_number',
      segmentTag: 'HDR',
      elementPosition: 2,
      severity: 'error',
    });
  });

  it('treats an empty string as missing', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_number = '';

    expect(validate(doc, SYNTHETIC_RESOLVED)[0]!.rule).toBe('required');
  });

  it('reports a required element missing inside a nested loop with array indices', () => {
    const doc = validDocument();
    delete ((doc.line_items as JsonObject[])[1]!.charges as JsonObject[])[0]!.indicator;

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('line_items[1].charges[0].indicator');
    expect(errors[0]!.segmentTag).toBe('CHG');
  });

  it('reports a value outside its referenced code list', () => {
    const doc = validDocument();
    (doc.header as JsonObject).purpose_code = 'ZZ';

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      rule: 'code_list',
      path: 'header.purpose_code',
      expected: 'purpose_codes',
      actual: 'ZZ',
      segmentTag: 'HDR',
      elementPosition: 1,
    });
  });

  it('reports a value outside an inline code list', () => {
    const doc = validDocument();
    ((doc.line_items as JsonObject[])[1]!.charges as JsonObject[])[0]!.indicator = 'Q';

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors[0]!.rule).toBe('code_list');
    expect(errors[0]!.path).toBe('line_items[1].charges[0].indicator');
  });

  it('reports a code list value in every array element that violates it', () => {
    const doc = validDocument();
    (doc.line_items as JsonObject[])[0]!.uom = 'XX';
    (doc.line_items as JsonObject[])[1]!.uom = 'YY';

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors.map((e) => e.path)).toEqual(['line_items[0].uom', 'line_items[1].uom']);
  });

  it('reports a wrong type', () => {
    const doc = validDocument();
    (doc.line_items as JsonObject[])[0]!.quantity = 'ten';

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors[0]).toMatchObject({
      rule: 'type',
      path: 'line_items[0].quantity',
      expected: 'number',
      actual: 'ten',
    });
  });

  it('reports a decimal in an integer element', () => {
    const doc = validDocument();
    (doc.line_items as JsonObject[])[0]!.line_number = 1.5;

    expect(validate(doc, SYNTHETIC_RESOLVED)[0]).toMatchObject({
      rule: 'type',
      expected: 'integer',
    });
  });

  it('accepts a numeric value that arrived as a string', () => {
    const doc = validDocument();
    (doc.line_items as JsonObject[])[0]!.quantity = '10';

    expect(validate(doc, SYNTHETIC_RESOLVED)).toEqual([]);
  });

  it('reports a date that does not match its format', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_date = '260813';

    expect(validate(doc, SYNTHETIC_RESOLVED)[0]).toMatchObject({
      rule: 'format',
      path: 'header.order_date',
      expected: 'CCYYMMDD',
    });
  });

  it('reports a date with the right shape but an impossible day', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_date = '20260231';

    expect(validate(doc, SYNTHETIC_RESOLVED)[0]!.rule).toBe('format');
  });

  it('accepts a leap day', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_date = '20240229';

    expect(validate(doc, SYNTHETIC_RESOLVED)).toEqual([]);
  });

  it('reports a value longer than maxLength', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_number = 'THIS-IS-FAR-TOO-LONG';

    expect(validate(doc, SYNTHETIC_RESOLVED)[0]).toMatchObject({
      rule: 'length',
      path: 'header.order_number',
      expected: '<= 10',
      actual: '20',
    });
  });

  it('collects every problem rather than stopping at the first', () => {
    const doc = validDocument();
    delete (doc.header as JsonObject).order_number;
    (doc.header as JsonObject).purpose_code = 'ZZ';
    (doc.line_items as JsonObject[])[0]!.uom = 'XX';

    const errors = validate(doc, SYNTHETIC_RESOLVED);
    expect(errors.map((e) => e.rule).sort()).toEqual(['code_list', 'code_list', 'required']);
  });

  it('skips code list checks when the referenced list is not loaded', () => {
    const mapping: ResolvedMapping = { ...SYNTHETIC_RESOLVED, codeLists: new Map() };
    const doc = validDocument();
    (doc.header as JsonObject).purpose_code = 'ZZ';

    expect(validate(doc, mapping)).toEqual([]);
  });
});

describe('validator: conditional rules', () => {
  it('fires a required rule when the condition matches', () => {
    const mapping = withRules([
      {
        id: 'blanket-needs-reference',
        description: 'A blanket order needs a contract reference',
        if: { path: 'header.order_type_code', equals: 'BK' },
        then: {
          path: 'header.contract_number',
          rule: 'required',
          condition: 'A contract number',
        },
      },
    ]);

    const doc = validDocument();
    (doc.header as JsonObject).order_type_code = 'BK';

    const errors = validate(doc, mapping);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      rule: 'conditional',
      ruleId: 'blanket-needs-reference',
      path: 'header.contract_number',
    });
    expect(errors[0]!.message).toContain('A contract number');
  });

  it('does not fire when the condition does not match', () => {
    const mapping = withRules([
      {
        id: 'blanket-needs-reference',
        if: { path: 'header.order_type_code', equals: 'BK' },
        then: { path: 'header.contract_number', rule: 'required' },
      },
    ]);

    expect(validate(validDocument(), mapping)).toEqual([]);
  });

  it('is satisfied when the required value is present', () => {
    const mapping = withRules([
      {
        id: 'blanket-needs-reference',
        if: { path: 'header.order_type_code', equals: 'BK' },
        then: { path: 'header.contract_number', rule: 'required' },
      },
    ]);

    const doc = validDocument();
    (doc.header as JsonObject).order_type_code = 'BK';
    (doc.header as JsonObject).contract_number = 'C-99';

    expect(validate(doc, mapping)).toEqual([]);
  });

  it('scopes a wildcard rule to each array element independently', () => {
    // "every line item priced above zero must carry a unit of measure"
    const mapping = withRules([
      {
        id: 'priced-item-needs-uom',
        if: { path: 'line_items[*].unit_price', exists: true },
        then: { path: 'line_items[*].uom', rule: 'required', condition: 'A unit of measure' },
      },
    ]);

    const doc = validDocument();
    // item 0 has unit_price and uom; give item 1 a price but take its uom away.
    (doc.line_items as JsonObject[])[1]!.unit_price = 7;
    delete (doc.line_items as JsonObject[])[1]!.uom;

    const errors = validate(doc, mapping);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('line_items[1].uom');
  });

  it('reports the right index when several array elements violate the rule', () => {
    const mapping = withRules([
      {
        id: 'priced-item-needs-uom',
        if: { path: 'line_items[*].quantity', exists: true },
        then: { path: 'line_items[*].uom', rule: 'required' },
      },
    ]);

    const doc = validDocument();
    delete (doc.line_items as JsonObject[])[0]!.uom;
    delete (doc.line_items as JsonObject[])[1]!.uom;

    expect(validate(doc, mapping).map((e) => e.path)).toEqual([
      'line_items[0].uom',
      'line_items[1].uom',
    ]);
  });

  it('scopes a doubly-nested wildcard rule to the exact offending element', () => {
    // Regression: substituting only the first `[*]` left the second one
    // unscoped, so a rule that should fail on charges[1] silently passed
    // because charges[0] satisfied it.
    const mapping = withRules([
      {
        id: 'charge-needs-amount',
        if: { path: 'line_items[*].charges[*].indicator', in: ['A', 'C'] },
        then: { path: 'line_items[*].charges[*].amount', rule: 'required' },
      },
    ]);

    const doc: JsonObject = {
      header: { purpose_code: '00', order_number: 'O', order_date: '20260813' },
      line_items: [
        { line_number: 1, quantity: 1, charges: [{ indicator: 'A', amount: 5 }] },
        {
          line_number: 2,
          quantity: 1,
          charges: [{ indicator: 'A', amount: 1 }, { indicator: 'C' }],
        },
      ],
    };

    const errors = validate(doc, mapping).filter((e) => e.rule === 'conditional');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('line_items[1].charges[1].amount');
  });

  it('treats a non-empty object or array as present for a required rule', () => {
    // Regression: objects stringify to "", so an array-of-objects path was
    // read as absent and `required` fired on a perfectly populated document.
    const mapping = withRules([
      {
        id: 'needs-parties',
        if: { path: 'header.purpose_code', equals: '00' },
        then: { path: 'header.parties[]', rule: 'required' },
      },
    ]);

    expect(validate(validDocument(), mapping)).toEqual([]);

    const empty = validDocument();
    (empty.header as JsonObject).parties = [];
    expect(validate(empty, mapping)).toHaveLength(1);
  });

  it('supports any_match over an array of objects', () => {
    const mapping = withRules([
      {
        id: 'needs-buyer',
        if: { path: 'header.purpose_code', equals: '00' },
        then: {
          path: 'header.parties[]',
          rule: 'any_match',
          anyMatch: { path: 'entity_code', equals: 'VN' },
          condition: "a party with entity_code 'VN'",
        },
      },
    ]);

    const errors = validate(validDocument(), mapping);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('header.parties');
    expect(errors[0]!.message).toContain("entity_code 'VN'");

    const doc = validDocument();
    (doc.header as JsonObject).parties = [{ entity_code: 'VN' }];
    expect(validate(doc, mapping)).toEqual([]);
  });

  it('supports forbidden, in, matches and min_items rules', () => {
    const doc = validDocument();
    (doc.header as JsonObject).order_type_code = 'DS';

    const forbidden = validate(
      doc,
      withRules([
        {
          id: 'no-trailer-for-ds',
          if: { path: 'header.order_type_code', equals: 'DS' },
          then: { path: 'trailer.line_count', rule: 'forbidden' },
        },
      ]),
    );
    expect(forbidden[0]).toMatchObject({ rule: 'conditional', path: 'trailer.line_count' });

    const inRule = validate(
      doc,
      withRules([
        {
          id: 'restricted-uom',
          if: { path: 'header.order_type_code', equals: 'DS' },
          then: { path: 'line_items[*].uom', rule: 'in', values: ['EA'] },
        },
      ]),
    );
    expect(inRule.map((e) => e.path)).toEqual(['line_items[1].uom']);

    const matches = validate(
      doc,
      withRules([
        {
          id: 'order-number-shape',
          if: { path: 'header.order_type_code', exists: true },
          then: { path: 'header.order_number', rule: 'matches', pattern: 'PO-\\d+' },
        },
      ]),
    );
    expect(matches[0]!.expected).toBe('PO-\\d+');

    const minItems = validate(
      doc,
      withRules([
        {
          id: 'needs-three-items',
          if: { path: 'header.order_type_code', exists: true },
          then: { path: 'line_items[]', rule: 'min_items', minItems: 3 },
        },
      ]),
    );
    expect(minItems[0]).toMatchObject({ path: 'line_items', expected: '3', actual: '2' });
  });

  it('honours a warning severity', () => {
    const mapping = withRules([
      {
        id: 'soft-rule',
        severity: 'warning',
        if: { path: 'header.purpose_code', equals: '00' },
        then: { path: 'header.missing_thing', rule: 'required' },
      },
    ]);

    expect(validate(validDocument(), mapping)[0]!.severity).toBe('warning');
  });

  it('can skip the conditional pass entirely', () => {
    const mapping = withRules([
      {
        id: 'soft-rule',
        if: { path: 'header.purpose_code', equals: '00' },
        then: { path: 'header.missing_thing', rule: 'required' },
      },
    ]);

    expect(validate(validDocument(), mapping, { skipConditionalRules: true })).toEqual([]);
    expect(validate(validDocument(), mapping)).toHaveLength(1);
  });

  it('supports in, notEquals and nonEmpty predicates in the if clause', () => {
    const doc = validDocument();

    const fired = validate(
      doc,
      withRules([
        {
          id: 'r',
          if: { path: 'header.purpose_code', in: ['00', '01'] },
          then: { path: 'header.absent', rule: 'required' },
        },
      ]),
    );
    expect(fired).toHaveLength(1);

    const notFired = validate(
      doc,
      withRules([
        {
          id: 'r',
          if: { path: 'header.purpose_code', notEquals: '00' },
          then: { path: 'header.absent', rule: 'required' },
        },
      ]),
    );
    expect(notFired).toEqual([]);

    const nonEmpty = validate(
      doc,
      withRules([
        {
          id: 'r',
          if: { path: 'header.order_number', nonEmpty: true },
          then: { path: 'header.absent', rule: 'required' },
        },
      ]),
    );
    expect(nonEmpty).toHaveLength(1);
  });
});
