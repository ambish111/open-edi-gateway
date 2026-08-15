/**
 * HTTP adapter tests.
 *
 * The controller takes plain request/response records, so every route runs
 * without binding a port — while still using the real container, real YAML and
 * the real 850 mapping underneath.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HttpController } from '../../src/adapters/http/http-controller';
import { createContainer } from '../../src/infrastructure/di/container';
import { withoutImplemented } from '../../src/adapters/http/roadmap';

const ROOT = join(__dirname, '..', '..');
const SAMPLE = readFileSync(join(ROOT, 'test/e2e/fixtures/850-sample.edi'), 'utf8');
const MALFORMED = readFileSync(join(ROOT, 'test/e2e/fixtures/850-malformed.edi'), 'utf8');

let controller: HttpController;

beforeAll(() => {
  controller = new HttpController(
    createContainer({
      mappingsDirectory: join(ROOT, 'mappings'),
      codeListsDirectory: join(ROOT, 'codelists'),
    }),
  );
});

function get(path: string, query: Record<string, string> = {}) {
  return controller.handle({ method: 'GET', path, query, body: '' });
}
function post(path: string, body: string, query: Record<string, string> = {}) {
  return controller.handle({ method: 'POST', path, query, body });
}
const parse = <T>(body: string): T => JSON.parse(body) as T;

describe('http: the playground page', () => {
  it('serves self-contained HTML at the root', async () => {
    const response = await get('/');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('<!doctype html>');
    // Self-contained: nothing is fetched from the network.
    expect(response.body).not.toMatch(/src="https?:/);
    expect(response.body).not.toMatch(/href="https?:/);
  });

  it('hard-codes no transaction set — it asks the engine instead', async () => {
    const response = await get('/');

    expect(response.body).not.toContain('850');
    expect(response.body).toContain('/api/mappings');
  });
});

describe('http: GET /api/mappings', () => {
  it('lists what the engine can load', async () => {
    const response = await get('/api/mappings');
    const body = parse<{ mappings: { transactionSet: string; version: string }[] }>(
      response.body,
    );

    expect(response.status).toBe(200);
    expect(body.mappings).toContainEqual({ transactionSet: '850', version: 'x12-4010' });
  });
});

describe('http: the roadmap (planned transaction sets)', () => {
  interface Planned {
    transactionSet: string;
    name: string;
    summary?: string;
    notes?: string[];
  }

  it('lists planned sets alongside the implemented ones', async () => {
    const body = parse<{
      mappings: { transactionSet: string }[];
      planned: Planned[];
      contact: { issuesUrl?: string };
    }>((await get('/api/mappings')).body);

    expect(body.mappings.map((m) => m.transactionSet)).toContain('850');
    expect(body.planned.map((p) => p.transactionSet)).toEqual(['856', '810']);
    expect(body.contact.issuesUrl).toBeTruthy();
  });

  it('serves the detail a planned set needs for its contact panel', async () => {
    const response = await get('/api/planned', { transactionSet: '856' });
    const body = parse<{ planned: Planned; contact: { buttonLabel?: string } }>(response.body);

    expect(response.status).toBe(200);
    expect(body.planned.name).toBe('Advance Ship Notice');
    expect(body.planned.summary).toBeTruthy();
    expect(body.planned.notes!.length).toBeGreaterThan(0);
    expect(body.contact.buttonLabel).toBeTruthy();
  });

  it('never offers a planned set that actually has a mapping', async () => {
    // The guard that matters: if someone adds 850 to roadmap.yaml by mistake,
    // the implemented mapping must win rather than the playground offering a
    // "not built yet" panel for something that plainly is.
    const roadmap = withoutImplemented(
      { contact: {}, planned: [{ transactionSet: '850', name: 'Purchase Order' }] },
      ['850'],
    );
    expect(roadmap.planned).toEqual([]);
  });

  it('reports an unknown code as not being on the roadmap', async () => {
    const response = await get('/api/planned', { transactionSet: '999' });

    expect(response.status).toBe(404);
    expect(parse<{ error: string }>(response.body).error).toContain('not on the roadmap');
  });

  it('does not offer a planned set through the mapping routes', async () => {
    // The dropdown greys these out, but the API must refuse them too.
    expect((await get('/api/mapping', { transactionSet: '856' })).status).toBe(400);
    expect((await get('/api/scenarios', { transactionSet: '856' })).status).toBe(400);
  });

  it('survives a missing roadmap file', async () => {
    const noRoadmap = new HttpController(
      createContainer({
        mappingsDirectory: join(ROOT, 'mappings'),
        codeListsDirectory: join(ROOT, 'codelists'),
        roadmapFile: join(ROOT, 'no-such-roadmap.yaml'),
      }),
    );
    const response = await noRoadmap.handle({
      method: 'GET',
      path: '/api/mappings',
      query: {},
      body: '',
    });
    const body = parse<{ mappings: unknown[]; planned: unknown[] }>(response.body);

    expect(response.status).toBe(200);
    expect(body.mappings.length).toBeGreaterThan(0);
    expect(body.planned).toEqual([]);
  });

  it('survives a malformed roadmap file without taking the engine down', async () => {
    const broken = new HttpController(
      createContainer({
        mappingsDirectory: join(ROOT, 'mappings'),
        codeListsDirectory: join(ROOT, 'codelists'),
        // Any existing non-roadmap YAML will fail the schema.
        roadmapFile: join(ROOT, 'codelists', 'x12-common.yaml'),
      }),
    );
    const body = parse<{ mappings: unknown[]; planned: unknown[]; roadmapProblem?: string }>(
      (await broken.handle({ method: 'GET', path: '/api/mappings', query: {}, body: '' })).body,
    );

    expect(body.mappings.length).toBeGreaterThan(0);
    expect(body.planned).toEqual([]);
    expect(body.roadmapProblem).toContain('does not match the expected schema');
  });
});

describe('http: GET /api/mapping', () => {
  it('describes a mapping as a JSON tree', async () => {
    const response = await get('/api/mapping', { transactionSet: '850' });
    const body = parse<{
      name: string;
      codeLists: string[];
      conditionalRules: { id: string; severity: string }[];
      root: { kind: string; id: string }[];
    }>(response.body);

    expect(response.status).toBe(200);
    expect(body.name).toBe('Purchase Order');
    expect(body.codeLists.length).toBeGreaterThan(0);
    expect(body.root.map((n) => n.id)).toContain('N1_LOOP');
    expect(body.conditionalRules.some((r) => r.severity === 'warning')).toBe(true);
  });

  it('reflects a partner overlay’s tightened bounds', async () => {
    const base = parse<{ root: { id: string; minOccurs: number; maxOccurs: number }[] }>(
      (await get('/api/mapping', { transactionSet: '850' })).body,
    );
    const acme = parse<{ root: { id: string; minOccurs: number; maxOccurs: number }[] }>(
      (await get('/api/mapping', { transactionSet: '850', partner: 'ACME' })).body,
    );

    const find = (root: { id: string; minOccurs: number; maxOccurs: number }[]) =>
      root.find((n) => n.id === 'N1_LOOP')!;

    expect(find(base.root)).toMatchObject({ minOccurs: 0, maxOccurs: 200 });
    expect(find(acme.root)).toMatchObject({ minOccurs: 1, maxOccurs: 10 });
  });

  it('returns 400 with a clear message when the transaction set is missing', async () => {
    const response = await get('/api/mapping');

    expect(response.status).toBe(400);
    expect(parse<{ error: string }>(response.body).error).toContain('transactionSet');
  });

  it('returns 400 for an unknown transaction set', async () => {
    const response = await get('/api/mapping', { transactionSet: '999' });

    expect(response.status).toBe(400);
    expect(parse<{ reason: string }>(response.body).reason).toBe('mapping_not_found');
  });
});

describe('http: POST /api/validate', () => {
  it('reports a conforming document as valid', async () => {
    const response = await post('/api/validate', SAMPLE, { transactionSet: '850' });
    const body = parse<{
      valid: boolean;
      structuralErrors: unknown[];
      validationErrors: unknown[];
      interchanges: { senderId: string; receiverId: string }[];
      documents: { json: Record<string, unknown> }[];
    }>(response.body);

    expect(response.status).toBe(200);
    expect(body.valid).toBe(true);
    expect(body.structuralErrors).toEqual([]);
    expect(body.validationErrors).toEqual([]);
    expect(body.interchanges[0]).toMatchObject({
      senderId: 'ACMERETAIL',
      receiverId: 'WIDGETSUPPLY',
    });
    expect(body.documents[0]!.json.header).toBeDefined();
  });

  it('returns the diagnostics for a malformed document, still with HTTP 200', async () => {
    // The request succeeded; it is the *document* that is invalid.
    const response = await post('/api/validate', MALFORMED, { transactionSet: '850' });
    const body = parse<{
      valid: boolean;
      structuralErrors: { rule: string }[];
      validationErrors: { rule: string; path: string }[];
    }>(response.body);

    expect(response.status).toBe(200);
    expect(body.valid).toBe(false);
    expect(body.structuralErrors.map((e) => e.rule)).toContain('occurs_max');
    expect(body.validationErrors.map((e) => e.rule)).toContain('type');
    expect(body.validationErrors.map((e) => e.path)).toContain('line_items[0].quantity');
  });

  it('applies a partner overlay', async () => {
    const response = await post('/api/validate', SAMPLE, {
      transactionSet: '850',
      partner: 'ACME',
    });

    expect(parse<{ partner: string; valid: boolean }>(response.body)).toMatchObject({
      partner: 'ACME',
      valid: true,
    });
  });

  it('does not crash on input that is not EDI', async () => {
    const response = await post('/api/validate', 'hello world', { transactionSet: '850' });
    const body = parse<{ valid: boolean; structuralErrors: { rule: string }[] }>(response.body);

    expect(response.status).toBe(200);
    expect(body.valid).toBe(false);
    expect(body.structuralErrors.map((e) => e.rule)).toContain('malformed');
  });
});

describe('http: POST /api/parse', () => {
  it('returns the projected JSON', async () => {
    const response = await post('/api/parse', SAMPLE, { transactionSet: '850' });
    const body = parse<{ documents: Record<string, Record<string, unknown>>[] }>(response.body);

    expect(response.status).toBe(200);
    expect(body.documents[0]!.header!.purchase_order_number).toBe('PO-88123');
  });

  it('honours the coercion and empty-element switches', async () => {
    const raw = parse<{ documents: { line_items: Record<string, unknown>[] }[] }>(
      (await post('/api/parse', SAMPLE, { transactionSet: '850', coerce: '0' })).body,
    );
    expect(raw.documents[0]!.line_items[0]!.quantity).toBe('48');

    const empty = parse<{ documents: { line_items: Record<string, unknown>[] }[] }>(
      (await post('/api/parse', SAMPLE, { transactionSet: '850', includeEmpty: '1' })).body,
    );
    expect(Object.keys(empty.documents[0]!.line_items[1]!)).toContain('product_id_2');
  });
});

describe('http: GET /api/generate', () => {
  it('generates a document that its own validate route accepts', async () => {
    const generated = parse<{ text: string; defects: unknown[] }>(
      (await get('/api/generate', { transactionSet: '850', full: '1' })).body,
    );

    expect(generated.text).toContain('ST*850*');
    expect(generated.defects).toEqual([]);

    const validated = parse<{ valid: boolean }>(
      (await post('/api/validate', generated.text, { transactionSet: '850' })).body,
    );
    expect(validated.valid).toBe(true);
  });

  it('generates a broken document and says what it broke', async () => {
    const generated = parse<{ text: string; defects: { kind: string }[] }>(
      (
        await get('/api/generate', {
          transactionSet: '850',
          full: '1',
          invalid: '1',
          defects: 'invalid_code,too_long',
        })
      ).body,
    );

    expect(generated.defects.map((d) => d.kind)).toEqual(['invalid_code', 'too_long']);

    const validated = parse<{ valid: boolean; validationErrors: { rule: string }[] }>(
      (await post('/api/validate', generated.text, { transactionSet: '850' })).body,
    );
    expect(validated.valid).toBe(false);
    expect(validated.validationErrors.map((e) => e.rule)).toEqual(
      expect.arrayContaining(['code_list', 'length']),
    );
  });

  it('rejects an unknown defect kind', async () => {
    const response = await get('/api/generate', {
      transactionSet: '850',
      invalid: '1',
      defects: 'nonsense',
    });

    expect(response.status).toBe(400);
    expect(parse<{ error: string }>(response.body).error).toContain('Unknown defect kind');
  });
});

describe('http: GET /api/sample (the Load demo button)', () => {
  it('serves the stored example document, and says it came from a file', async () => {
    const response = await get('/api/sample', { transactionSet: '850' });
    const body = parse<{ text: string; source: string; note: string }>(response.body);

    expect(response.status).toBe(200);
    expect(body.source).toBe('file');
    expect(body.note).toContain('anonymised');
    // A real document, not the generator's placeholder values.
    expect(body.text).not.toContain('SAMPLE');
  });

  it('serves a demo that validates cleanly and projects real data', async () => {
    const body = parse<{ text: string }>(
      (await get('/api/sample', { transactionSet: '850' })).body,
    );
    const result = parse<{
      valid: boolean;
      documents: { json: { line_items: unknown[]; header: { parties: unknown[] } } }[];
    }>((await post('/api/validate', body.text, { transactionSet: '850' })).body);

    expect(result.valid).toBe(true);
    expect(result.documents[0]!.json.line_items.length).toBeGreaterThan(1);
    expect(result.documents[0]!.json.header.parties.length).toBeGreaterThan(1);
  });

  it('falls back to a generated document when a mapping has no stored sample', async () => {
    const withoutSamples = new HttpController(
      createContainer({
        mappingsDirectory: join(ROOT, 'mappings'),
        codeListsDirectory: join(ROOT, 'codelists'),
        samplesDirectory: join(ROOT, 'no-such-directory'),
      }),
    );

    const response = await withoutSamples.handle({
      method: 'GET',
      path: '/api/sample',
      query: { transactionSet: '850' },
      body: '',
    });
    const body = parse<{ text: string; source: string; note: string }>(response.body);

    expect(response.status).toBe(200);
    expect(body.source).toBe('generated');
    expect(body.note).toContain('No stored example');
    expect(body.text).toContain('ST*850*');
  });

  it('reports an unknown transaction set rather than serving nothing', async () => {
    const response = await get('/api/sample', { transactionSet: '999' });
    expect(response.status).toBe(400);
  });
});

describe('http: test scenarios (the playground fill buttons)', () => {
  interface Scenario {
    id: string;
    group: string;
    label: string;
    expect: string;
  }

  const scenarios = async (): Promise<Scenario[]> =>
    parse<{ scenarios: Scenario[] }>(
      (await get('/api/scenarios', { transactionSet: '850' })).body,
    ).scenarios;

  const load = async (id: string) =>
    parse<{ text: string; note?: string; error?: string }>(
      (await get('/api/scenario', { id, transactionSet: '850' })).body,
    );

  const validate = async (text: string) =>
    parse<{
      valid: boolean;
      structuralErrors: { rule: string }[];
      validationErrors: { rule: string; ruleId?: string; severity: string }[];
    }>((await post('/api/validate', text, { transactionSet: '850' })).body);

  it('offers scenarios in every category', async () => {
    const groups = new Set((await scenarios()).map((s) => s.group));

    expect(groups).toContain('Valid');
    expect(groups).toContain('Content');
    expect(groups).toContain('Structure');
    expect(groups).toContain('Rules');
    expect(groups).toContain('Junk');
  });

  it('offers one scenario per conditional rule the mapping declares', async () => {
    const ruleScenarios = (await scenarios()).filter((s) => s.group === 'Rules');
    const mapping = parse<{ conditionalRules: { id: string }[] }>(
      (await get('/api/mapping', { transactionSet: '850' })).body,
    );

    expect(ruleScenarios.map((s) => s.id.replace('rule:', '')).sort()).toEqual(
      mapping.conditionalRules.map((r) => r.id).sort(),
    );
  });

  it('every offered scenario loads without error', async () => {
    for (const scenario of await scenarios()) {
      const loaded = await load(scenario.id);
      expect(loaded.error, scenario.id).toBeUndefined();
      expect(typeof loaded.text, scenario.id).toBe('string');
    }
  });

  it('"Valid" scenarios really do validate cleanly', async () => {
    for (const scenario of (await scenarios()).filter((s) => s.group === 'Valid')) {
      const result = await validate((await load(scenario.id)).text);
      expect(result.structuralErrors, scenario.id).toEqual([]);
      expect(result.validationErrors, scenario.id).toEqual([]);
      expect(result.valid, scenario.id).toBe(true);
    }
  });

  it('"Content" scenarios produce content errors and no structural damage', async () => {
    for (const scenario of (await scenarios()).filter((s) => s.group === 'Content')) {
      const result = await validate((await load(scenario.id)).text);
      expect(result.structuralErrors, scenario.id).toEqual([]);
      expect(result.validationErrors.length, scenario.id).toBeGreaterThan(0);
      expect(result.valid, scenario.id).toBe(false);
    }
  });

  it('"Structure" scenarios produce structural errors', async () => {
    for (const scenario of (await scenarios()).filter((s) => s.group === 'Structure')) {
      const result = await validate((await load(scenario.id)).text);
      expect(result.structuralErrors.length, scenario.id).toBeGreaterThan(0);
    }
  });

  it('"Junk" scenarios are reported, not crashed on', async () => {
    for (const scenario of (await scenarios()).filter((s) => s.group === 'Junk')) {
      const result = await validate((await load(scenario.id)).text);
      expect(result.structuralErrors.length, scenario.id).toBeGreaterThan(0);
      expect(result.valid, scenario.id).toBe(false);
    }
  });

  it('each "Rules" scenario trips exactly the rule it advertises', async () => {
    // The real assertion: the named rule fires. Whether the document ends up
    // "invalid" depends on the rule's severity — a warning-level rule leaves it
    // valid, and its button says so.
    for (const scenario of (await scenarios()).filter((s) => s.group === 'Rules')) {
      const ruleId = scenario.id.replace('rule:', '');
      const result = await validate((await load(scenario.id)).text);

      const fired = result.validationErrors.filter((e) => e.ruleId === ruleId);
      expect(fired.length, `${ruleId} should fire`).toBeGreaterThan(0);
      expect(result.structuralErrors, ruleId).toEqual([]);

      const warning = fired.every((e) => e.severity === 'warning');
      expect(result.valid, `${ruleId} severity vs validity`).toBe(warning);
      expect(scenario.expect.startsWith(warning ? 'Warning' : 'Error'), ruleId).toBe(true);
    }
  });

  it('rejects an unknown scenario id', async () => {
    const response = await get('/api/scenario', { id: 'nope:nothing', transactionSet: '850' });

    expect(response.status).toBe(404);
    expect(parse<{ error: string }>(response.body).error).toContain('Unknown scenario');
  });
});

describe('http: unknown routes', () => {
  it('returns 404 as JSON', async () => {
    const response = await get('/nope');

    expect(response.status).toBe(404);
    expect(parse<{ error: string }>(response.body).error).toContain('No route for GET /nope');
  });

  it('does not accept a GET on a POST-only route', async () => {
    expect((await get('/api/validate')).status).toBe(404);
  });
});
