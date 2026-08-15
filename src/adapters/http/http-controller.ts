/**
 * HTTP adapter: routes requests to use cases.
 *
 * A sibling of the CLI adapter, wired through the same container. It is written
 * against plain request/response records rather than Node's `IncomingMessage`,
 * so every route can be tested without opening a socket — the same trick the
 * CLI controller uses with its injected streams.
 *
 * Note there is nothing transaction-specific here, and nothing in the page it
 * serves either: the browser asks the engine which mappings exist and builds
 * its own controls from the answer.
 */

import type { Container } from '../../infrastructure/di/container';
import { MappingError } from '../../domain/errors/mapping-error';
import type { MappingNodeDef, ResolvedMapping } from '../../domain/entities/mapping';
import type { DefectKind } from '../../domain/services/generator';
import { ALL_DEFECT_KINDS } from '../../application/use-cases/generate-invalid-document.use-case';
import { PLAYGROUND_HTML } from './playground';
import { withoutImplemented } from './roadmap';

export interface HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };
const HTML_HEADERS = { 'content-type': 'text/html; charset=utf-8' };
const TEXT_HEADERS = { 'content-type': 'text/plain; charset=utf-8' };

function json(status: number, value: unknown): HttpResponse {
  return { status, headers: JSON_HEADERS, body: JSON.stringify(value, null, 2) };
}

export class HttpController {
  private readonly container: Container;

  constructor(container: Container) {
    this.container = container;
  }

  async handle(request: HttpRequest): Promise<HttpResponse> {
    try {
      return await this.route(request);
    } catch (error) {
      // A mapping fault is the caller's problem (bad transaction set, illegal
      // overlay); anything else is ours.
      if (error instanceof MappingError) {
        return json(400, { error: error.message, reason: error.reason, at: error.at ?? null });
      }
      const message = error instanceof Error ? error.message : String(error);
      return json(500, { error: message });
    }
  }

  private async route(request: HttpRequest): Promise<HttpResponse> {
    const { method, path } = request;

    if (method === 'GET' && (path === '/' || path === '/index.html')) {
      return { status: 200, headers: HTML_HEADERS, body: PLAYGROUND_HTML };
    }
    if (method === 'GET' && path === '/api/mappings') return this.listMappings();
    if (method === 'GET' && path === '/api/mapping') return this.describeMapping(request);
    if (method === 'GET' && path === '/api/generate') return this.generate(request);
    if (method === 'GET' && path === '/api/scenarios') return this.listScenarios(request);
    if (method === 'GET' && path === '/api/scenario') return this.getScenario(request);
    if (method === 'GET' && path === '/api/sample') return this.getSample(request);
    if (method === 'GET' && path === '/api/planned') return this.plannedDetails(request);
    if (method === 'POST' && path === '/api/validate') return this.validate(request);
    if (method === 'POST' && path === '/api/parse') return this.parse(request);

    return json(404, { error: `No route for ${method} ${path}.` });
  }

  /**
   * What the engine can load, plus what it cannot load yet.
   *
   * The planned list is filtered against the implemented one, so the moment a
   * mapping file lands the roadmap entry stops being offered — a real mapping
   * always beats a plan, without anyone remembering to edit two places.
   */
  private async listMappings(): Promise<HttpResponse> {
    const mappings = await this.container.mappingRepository.listMappings();
    const roadmap = withoutImplemented(
      this.container.roadmap,
      mappings.map((m) => m.transactionSet),
    );

    return json(200, {
      mappings,
      planned: roadmap.planned,
      contact: roadmap.contact,
      ...(roadmap.problem ? { roadmapProblem: roadmap.problem } : {}),
    });
  }

  /** Details for a planned transaction set, for the "get in touch" panel. */
  private async plannedDetails(request: HttpRequest): Promise<HttpResponse> {
    const code = request.query.transactionSet ?? '';
    const mappings = await this.container.mappingRepository.listMappings();
    const roadmap = withoutImplemented(
      this.container.roadmap,
      mappings.map((m) => m.transactionSet),
    );
    const planned = roadmap.planned.find((entry) => entry.transactionSet === code);

    if (!planned) {
      return json(404, {
        error: `"${code}" is not on the roadmap. It may already be implemented — check /api/mappings.`,
      });
    }
    return json(200, { planned, contact: roadmap.contact });
  }

  private async describeMapping(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    return json(200, {
      transactionSet: mapping.transactionSet,
      version: mapping.version,
      name: mapping.name,
      partner: mapping.partner ?? null,
      codeLists: [...mapping.codeLists.keys()].sort(),
      conditionalRules: (mapping.conditionalRules ?? []).map((rule) => ({
        id: rule.id,
        description: rule.description ?? null,
        severity: rule.severity ?? 'error',
      })),
      root: mapping.root.map(summarizeNode),
    });
  }

  private async generate(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    const generate = {
      includeOptional: request.query.full === '1',
      includeOptionalElements: request.query.full === '1',
      loopIterations: Number(request.query.iterations ?? '1') || 1,
    };
    const serialize = { lineBreaks: request.query.pretty !== '0' };

    if (request.query.invalid === '1') {
      const defects = parseDefects(request.query.defects);
      const result = this.container.generateInvalidDocument.execute({
        mapping,
        defects,
        generate,
        serialize,
      });
      return json(200, { text: result.text, defects: result.defects });
    }

    const result = this.container.generateValidDocument.execute({
      mapping,
      generate,
      serialize,
    });
    return json(200, { text: result.text, defects: [] });
  }

  private async validate(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    const parsed = this.container.parseDocument.execute({ text: request.body, mapping });

    const documents = parsed.transactionSets.map((transaction) => {
      const validated = this.container.validateDocument.execute({
        ast: transaction.ast,
        mapping,
      });
      return {
        controlNumber: transaction.ast.controlNumber,
        json: validated.json,
        structuralErrors: transaction.structuralErrors,
        validationErrors: validated.errors,
      };
    });

    const validationErrors = documents.flatMap((d) => d.validationErrors);
    const valid =
      parsed.structuralErrors.length === 0 &&
      validationErrors.every((e) => e.severity !== 'error');

    return json(200, {
      transactionSet: mapping.transactionSet,
      partner: mapping.partner ?? null,
      valid,
      interchanges: parsed.envelope.interchanges.map((interchange) => ({
        controlNumber: interchange.controlNumber,
        senderId: interchange.senderId,
        receiverId: interchange.receiverId,
        transactionSets: interchange.groups.flatMap((group) =>
          group.transactionSets.map((t) => t.code),
        ),
      })),
      structuralErrors: parsed.structuralErrors,
      validationErrors,
      documents,
    });
  }

  private async parse(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    const parsed = this.container.parseDocument.execute({ text: request.body, mapping });

    const documents = parsed.transactionSets.map(
      (transaction) =>
        this.container.projectDocument.execute({
          ast: transaction.ast,
          options: {
            includeEmpty: request.query.includeEmpty === '1',
            coerceTypes: request.query.coerce !== '0',
          },
        }).json,
    );

    return json(200, {
      documents,
      structuralErrors: parsed.structuralErrors,
    });
  }

  /**
   * The demo document: a real (anonymised) example kept next to the mapping.
   *
   * Falls back to a generated document when a mapping has no sample on disk, so
   * the button works for every mapping — and says which of the two it gave you,
   * because "a real partner sent this" and "the engine made this up" are very
   * different claims.
   */
  private async getSample(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    const stored = await this.container.sampleRepository.loadSample({
      transactionSet: mapping.transactionSet,
      ...(request.query.version ? { version: request.query.version } : {}),
    });

    if (stored !== null && stored.trim().length > 0) {
      return json(200, {
        text: stored,
        source: 'file',
        note: `Example ${mapping.transactionSet} document (${mapping.name}), anonymised.`,
      });
    }

    const generated = this.container.generateValidDocument.execute({
      mapping,
      generate: FULL,
      serialize: PRETTY,
    });
    return json(200, {
      text: generated.text,
      source: 'generated',
      note: `No stored example for ${mapping.transactionSet}; generated one from the mapping.`,
    });
  }

  /* ---------------------------------------------------------------- *
   * Test scenarios — the playground's fill buttons
   *
   * Every scenario is produced from the mapping itself, so the buttons follow
   * whatever mapping is loaded rather than describing one particular document
   * type. A scenario that cannot be produced for the current mapping is left
   * out of the list rather than offered and then failing.
   * ---------------------------------------------------------------- */

  private async listScenarios(request: HttpRequest): Promise<HttpResponse> {
    const mapping = await this.load(request);
    const scenarios: ScenarioMeta[] = [
      { id: 'valid:minimal', group: 'Valid', label: 'Minimal', expect: 'No problems found' },
      {
        id: 'valid:full',
        group: 'Valid',
        label: 'Every optional field',
        expect: 'No problems found',
      },
      {
        id: 'valid:delimiters',
        group: 'Valid',
        label: 'Unusual delimiters',
        expect: 'No problems found — delimiters are detected, not assumed',
      },
    ];

    // Offer a button per defect kind, but only where the defect can actually
    // land somewhere in this mapping.
    for (const kind of ALL_DEFECT_KINDS) {
      const generated = this.container.generateInvalidDocument.execute({
        mapping,
        defects: [kind],
        generate: FULL,
      });
      if (generated.defects.length === 0) continue;
      scenarios.push({
        id: `defect:${kind}`,
        group: STRUCTURAL_DEFECTS.has(kind) ? 'Structure' : 'Content',
        label: DEFECT_LABELS[kind],
        expect: generated.defects[0]!.description,
      });
    }

    for (const rule of mapping.conditionalRules ?? []) {
      const violation = this.container.generateRuleViolation.execute({
        mapping,
        ruleId: rule.id,
      });
      if (!violation) continue;
      scenarios.push({
        id: `rule:${rule.id}`,
        group: 'Rules',
        label: rule.id,
        expect: `${rule.severity === 'warning' ? 'Warning' : 'Error'}: ${
          rule.description ?? rule.then.condition ?? rule.id
        }`,
      });
    }

    scenarios.push(
      {
        id: 'junk:not-edi',
        group: 'Junk',
        label: 'Not EDI at all',
        expect: 'malformed — no segment terminator',
      },
      {
        id: 'junk:truncated',
        group: 'Junk',
        label: 'Truncated mid-document',
        expect: 'envelope errors, and whatever could still be parsed',
      },
      {
        id: 'junk:empty',
        group: 'Junk',
        label: 'Empty input',
        expect: 'malformed — input is empty',
      },
    );

    return json(200, { scenarios });
  }

  private async getScenario(request: HttpRequest): Promise<HttpResponse> {
    const id = request.query.id ?? '';
    const mapping = await this.load(request);
    const [kind, rest] = splitOnce(id, ':');

    const valid = (options: Parameters<typeof this.container.generateValidDocument.execute>[0]) =>
      this.container.generateValidDocument.execute(options).text;

    if (kind === 'valid') {
      if (rest === 'minimal') {
        return json(200, { id, text: valid({ mapping, serialize: PRETTY }) });
      }
      if (rest === 'full') {
        return json(200, { id, text: valid({ mapping, generate: FULL, serialize: PRETTY }) });
      }
      if (rest === 'delimiters') {
        return json(200, {
          id,
          text: valid({
            mapping,
            generate: FULL,
            serialize: PRETTY,
            envelope: {
              delimiters: { element: '|', component: '>', segment: "'", repetition: '^' },
            },
          }),
          note: 'Element separator "|", component ">", terminator "\'".',
        });
      }
    }

    if (kind === 'defect') {
      const generated = this.container.generateInvalidDocument.execute({
        mapping,
        defects: [rest as DefectKind],
        generate: FULL,
        serialize: PRETTY,
      });
      if (generated.defects.length === 0) {
        return json(404, { error: `Defect "${rest}" cannot be applied to this mapping.` });
      }
      return json(200, {
        id,
        text: generated.text,
        note: generated.defects.map((d) => d.description).join(' '),
      });
    }

    if (kind === 'rule') {
      const violation = this.container.generateRuleViolation.execute({
        mapping,
        ruleId: rest,
        serialize: PRETTY,
      });
      if (!violation) {
        return json(404, { error: `Rule "${rest}" cannot be demonstrated for this mapping.` });
      }
      return json(200, { id, text: violation.text, note: violation.description });
    }

    if (kind === 'junk') {
      if (rest === 'empty') return json(200, { id, text: '' });
      if (rest === 'not-edi') {
        return json(200, {
          id,
          text: 'Dear supplier,\n\nPlease send 12 units of the blue widget.\n\nThanks!\n',
        });
      }
      if (rest === 'truncated') {
        const full = valid({ mapping, generate: FULL, serialize: PRETTY });
        const lines = full.split('\n').filter((line) => line.length > 0);
        return json(200, {
          id,
          text: `${lines.slice(0, Math.max(3, Math.floor(lines.length * 0.6))).join('\n')}\n`,
          note: 'The document stops partway through, with no closing trailers.',
        });
      }
    }

    return json(404, { error: `Unknown scenario "${id}".` });
  }

  private async load(request: HttpRequest): Promise<ResolvedMapping> {
    const transactionSet = request.query.transactionSet;
    if (!transactionSet) {
      throw new MappingError(
        'missing_transaction_set',
        'Query parameter "transactionSet" is required.',
      );
    }
    return this.container.loadResolvedMapping.execute({
      transactionSet,
      ...(request.query.version ? { version: request.query.version } : {}),
      ...(request.query.partner ? { partner: request.query.partner } : {}),
    });
  }
}

/** A compact, JSON-safe view of a mapping node for the browser. */
function summarizeNode(node: MappingNodeDef): unknown {
  if (node.kind === 'loop') {
    return {
      kind: 'loop',
      id: node.loop,
      trigger: node.triggerSegment,
      minOccurs: node.minOccurs,
      maxOccurs: node.maxOccurs,
      jsonPath: node.jsonPath,
      children: node.segments.map(summarizeNode),
    };
  }
  return {
    kind: 'segment',
    id: node.segment,
    minOccurs: node.minOccurs,
    maxOccurs: node.maxOccurs,
    jsonPath: node.jsonPath ?? null,
    elements: node.elements.map((element) => ({
      position: element.position,
      component: element.component ?? null,
      field: element.field,
      type: element.type ?? null,
      required: element.required === true,
      codes: element.codesRef ?? (element.codes ? element.codes.join(', ') : null),
      format: element.format ?? null,
    })),
  };
}

/** One fill button in the playground. */
interface ScenarioMeta {
  readonly id: string;
  readonly group: 'Valid' | 'Structure' | 'Content' | 'Rules' | 'Junk';
  readonly label: string;
  /** What the user should expect to see after loading it. */
  readonly expect: string;
}

const FULL = { includeOptional: true, includeOptionalElements: true } as const;
const PRETTY = { lineBreaks: true } as const;

const STRUCTURAL_DEFECTS = new Set<DefectKind>([
  'missing_required_segment',
  'too_many_occurrences',
  'unexpected_segment',
  'out_of_order_segment',
]);

const DEFECT_LABELS: Record<DefectKind, string> = {
  missing_required_element: 'Missing required value',
  invalid_code: 'Value outside its code list',
  invalid_type: 'Wrong type',
  invalid_format: 'Wrong date/time format',
  too_long: 'Value too long',
  missing_required_segment: 'Missing required segment',
  too_many_occurrences: 'Segment repeated too often',
  unexpected_segment: 'Unknown segment',
  out_of_order_segment: 'Segment out of order',
};

function splitOnce(value: string, separator: string): [string, string] {
  const at = value.indexOf(separator);
  return at === -1 ? [value, ''] : [value.slice(0, at), value.slice(at + 1)];
}

function parseDefects(value: string | undefined): DefectKind[] | undefined {
  if (!value) return undefined;
  const requested = value.split(',').map((part) => part.trim()).filter(Boolean);
  const unknown = requested.filter((kind) => !ALL_DEFECT_KINDS.includes(kind as DefectKind));
  if (unknown.length > 0) {
    throw new MappingError(
      'unknown_defect_kind',
      `Unknown defect kind(s): ${unknown.join(', ')}. Known kinds: ${ALL_DEFECT_KINDS.join(', ')}.`,
    );
  }
  return requested as DefectKind[];
}

export const HTTP_TEXT_HEADERS = TEXT_HEADERS;
