/**
 * Projected JSON + mapping -> ValidationError[].
 *
 * Two passes, both pure:
 *
 *  1. Element rules (required / type / format / code_list / length). These are
 *     driven by walking the mapping tree in parallel with the projected JSON,
 *     which is what lets every error report a real path *with array indices*
 *     (`line_items[2].charges[0].amount`) as well as the segment tag and
 *     element position the value came from.
 *
 *  2. Conditional rules, evaluated against the projected JSON via a small path
 *     language supporting `[*]` wildcards.
 */

import type { CodeList } from '../entities/code-list';
import type {
  ConditionalRule,
  ElementDef,
  ElementType,
  LoopDef,
  MappingNodeDef,
  PathPredicate,
  ResolvedMapping,
  SegmentDef,
  ThenClause,
} from '../entities/mapping';
import { createValidationError, type ValidationError } from '../errors/validation-error';
import type { JsonObject, JsonValue } from './projector';

export interface ValidateOptions {
  /** Skip the conditional rules pass; element rules always run. */
  readonly skipConditionalRules?: boolean;
}

/* ------------------------------------------------------------------ *
 * Path helpers
 * ------------------------------------------------------------------ */

interface PathStep {
  readonly key: string;
  /** `all`: `[*]`; a number: `[2]`; undefined: not an array step. */
  readonly index?: number | 'all';
}

/** Parses `a.b[*].c[2]` into ordered steps. */
export function parseJsonPath(path: string): PathStep[] {
  const steps: PathStep[] = [];
  for (const raw of path.split('.')) {
    if (raw.length === 0) continue;
    const match = /^([^[\]]+)((?:\[[^\]]*\])*)$/.exec(raw);
    if (!match) {
      steps.push({ key: raw });
      continue;
    }
    const key = match[1] as string;
    const brackets = (match[2] as string).match(/\[[^\]]*\]/g) ?? [];
    if (brackets.length === 0) {
      steps.push({ key });
      continue;
    }
    brackets.forEach((bracket, i) => {
      const inner = bracket.slice(1, -1);
      const index = inner === '*' || inner === '' ? ('all' as const) : Number(inner);
      steps.push({ key: i === 0 ? key : '', index });
    });
  }
  return steps;
}

/** A value found at a concrete path, with the wildcards resolved to indices. */
export interface PathMatch {
  readonly path: string;
  readonly value: JsonValue | undefined;
  /** True when the container existed and the key was present. */
  readonly present: boolean;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolves a path against a document, fanning out over `[*]` wildcards.
 *
 * A path whose container is missing yields a single non-present match, so
 * "required" rules can still report a sensible path.
 */
export function resolvePath(root: JsonValue | undefined, path: string): PathMatch[] {
  let frontier: PathMatch[] = [{ path: '', value: root, present: root !== undefined }];

  for (const step of parseJsonPath(path)) {
    const next: PathMatch[] = [];
    for (const match of frontier) {
      let container = match.value;
      let currentPath = match.path;

      if (step.key !== '') {
        if (!isObject(container)) {
          next.push({ path: join(currentPath, step.key), value: undefined, present: false });
          continue;
        }
        const value = container[step.key];
        currentPath = join(currentPath, step.key);
        container = value;
        if (step.index === undefined) {
          next.push({
            path: currentPath,
            value,
            present: Object.prototype.hasOwnProperty.call(match.value as JsonObject, step.key),
          });
          continue;
        }
      }

      if (step.index === undefined) continue;

      if (!Array.isArray(container)) {
        next.push({ path: `${currentPath}[*]`, value: undefined, present: false });
        continue;
      }
      if (step.index === 'all') {
        container.forEach((item, i) => {
          next.push({ path: `${currentPath}[${i}]`, value: item, present: true });
        });
        if (container.length === 0) {
          next.push({ path: `${currentPath}[*]`, value: undefined, present: false });
        }
      } else {
        const item = container[step.index];
        next.push({
          path: `${currentPath}[${step.index}]`,
          value: item,
          present: item !== undefined,
        });
      }
    }
    frontier = next;
  }

  return frontier;
}

function join(prefix: string, key: string): string {
  return prefix.length === 0 ? key : `${prefix}.${key}`;
}

/* ------------------------------------------------------------------ *
 * Pass 1 — element rules
 * ------------------------------------------------------------------ */

const DATE_FORMATS: Record<string, RegExp> = {
  CCYYMMDD: /^\d{8}$/,
  YYMMDD: /^\d{6}$/,
};

const TIME_FORMATS: Record<string, RegExp> = {
  HHMM: /^\d{4}$/,
  HHMMSS: /^\d{6}$/,
  HHMMSSD: /^\d{7}$/,
  HHMMSSDD: /^\d{8}$/,
};

function isValidCalendarDate(value: string, format: string): boolean {
  const century = format === 'CCYYMMDD';
  const year = Number(value.slice(0, century ? 4 : 2));
  const month = Number(value.slice(century ? 4 : 2, century ? 6 : 4));
  const day = Number(value.slice(century ? 6 : 4));
  if (month < 1 || month > 12 || day < 1) return false;
  const fullYear = century ? year : 2000 + year;
  const daysInMonth = new Date(Date.UTC(fullYear, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function isValidClockTime(value: string): boolean {
  const hours = Number(value.slice(0, 2));
  const minutes = Number(value.slice(2, 4));
  const seconds = value.length >= 6 ? Number(value.slice(4, 6)) : 0;
  return hours <= 23 && minutes <= 59 && seconds <= 59;
}

/** Where a value came from, so errors can point back at the EDI. */
interface Origin {
  readonly segmentTag: string;
  readonly elementPosition: number;
}

function checkElementValue(
  value: JsonValue,
  def: ElementDef,
  path: string,
  origin: Origin,
  codeLists: ReadonlyMap<string, CodeList>,
  errors: ValidationError[],
): void {
  const text = typeof value === 'string' ? value : String(value);

  if (def.type !== undefined && !matchesType(value, text, def.type)) {
    errors.push(
      createValidationError('type', path, `Expected ${describeType(def.type)}.`, {
        ...origin,
        expected: def.type,
        actual: text,
      }),
    );
    return; // A value of the wrong type cannot meaningfully fail format too.
  }

  if (def.format !== undefined && !matchesFormat(text, def.type, def.format)) {
    errors.push(
      createValidationError('format', path, `Value does not match format ${def.format}.`, {
        ...origin,
        expected: def.format,
        actual: text,
      }),
    );
  }

  if (def.minLength !== undefined && text.length < def.minLength) {
    errors.push(
      createValidationError(
        'length',
        path,
        `Value is ${text.length} characters but at least ${def.minLength} are required.`,
        { ...origin, expected: `>= ${def.minLength}`, actual: String(text.length) },
      ),
    );
  }
  if (def.maxLength !== undefined && text.length > def.maxLength) {
    errors.push(
      createValidationError(
        'length',
        path,
        `Value is ${text.length} characters but at most ${def.maxLength} are allowed.`,
        { ...origin, expected: `<= ${def.maxLength}`, actual: String(text.length) },
      ),
    );
  }

  const allowed = allowedCodes(def, codeLists);
  if (allowed && !allowed.has(text)) {
    errors.push(
      createValidationError('code_list', path, `"${text}" is not an allowed value.`, {
        ...origin,
        expected: def.codesRef ?? [...allowed].join(', '),
        actual: text,
      }),
    );
  }
}

function allowedCodes(
  def: ElementDef,
  codeLists: ReadonlyMap<string, CodeList>,
): Set<string> | undefined {
  if (def.codes) return new Set(def.codes);
  if (!def.codesRef) return undefined;
  const list = codeLists.get(def.codesRef);
  // An unresolved reference is a mapping fault, caught at load time; validating
  // against nothing here would silently pass every value, so skip the check.
  if (!list) return undefined;
  return new Set(list.codes.map((entry) => entry.code));
}

function matchesType(value: JsonValue, text: string, type: ElementType): boolean {
  switch (type) {
    case 'number':
      return typeof value === 'number' || /^[+-]?\d*\.?\d+$/.test(text);
    case 'integer':
      return (
        (typeof value === 'number' && Number.isInteger(value)) || /^[+-]?\d+$/.test(text)
      );
    case 'date':
    case 'time':
      return /^\d+$/.test(text);
    case 'id':
    case 'string':
      return true;
  }
}

function matchesFormat(text: string, type: ElementType | undefined, format: string): boolean {
  if (type === 'date') {
    const pattern = DATE_FORMATS[format];
    if (!pattern) return true; // Unknown format strings are not enforced.
    return pattern.test(text) && isValidCalendarDate(text, format);
  }
  if (type === 'time') {
    const pattern = TIME_FORMATS[format];
    if (!pattern) return true;
    return pattern.test(text) && isValidClockTime(text);
  }
  // For non-temporal types, a format is treated as a regular expression.
  try {
    return new RegExp(`^(?:${format})$`).test(text);
  } catch {
    return true;
  }
}

function describeType(type: ElementType): string {
  return type === 'integer' ? 'a whole number' : type === 'number' ? 'a number' : `a ${type}`;
}

/**
 * Walks the mapping tree against the projected JSON, checking element rules.
 *
 * `basePath` is the concrete JSON path of the container the current mapping
 * nodes project into — this is what keeps array indices real in error paths.
 */
function checkNodes(
  nodes: readonly MappingNodeDef[],
  container: JsonValue | undefined,
  basePath: string,
  codeLists: ReadonlyMap<string, CodeList>,
  errors: ValidationError[],
): void {
  for (const node of nodes) {
    if (node.kind === 'segment') checkSegmentNode(node, container, basePath, codeLists, errors);
    else checkLoopNode(node, container, basePath, codeLists, errors);
  }
}

function checkSegmentNode(
  def: SegmentDef,
  container: JsonValue | undefined,
  basePath: string,
  codeLists: ReadonlyMap<string, CodeList>,
  errors: ValidationError[],
): void {
  for (const target of targetsFor(def.jsonPath, container, basePath)) {
    // An absent optional segment has nothing to validate; an absent required
    // one was already reported structurally by the AST builder.
    if (!target.present && def.minOccurs === 0) continue;
    if (!isObject(target.value)) {
      if (def.minOccurs > 0 && def.jsonPath) {
        for (const element of def.elements.filter((e) => e.required)) {
          errors.push(
            createValidationError(
              'required',
              join(target.path, element.field),
              `Required value is missing.`,
              { segmentTag: def.segment, elementPosition: element.position },
            ),
          );
        }
      }
      continue;
    }
    checkElements(def, target.value, target.path, codeLists, errors);
  }
}

function checkElements(
  def: SegmentDef,
  object: JsonObject,
  objectPath: string,
  codeLists: ReadonlyMap<string, CodeList>,
  errors: ValidationError[],
): void {
  for (const element of def.elements) {
    const path = join(objectPath, element.field);
    const origin: Origin = { segmentTag: def.segment, elementPosition: element.position };
    const value = object[element.field];
    const missing = value === undefined || value === null || value === '';

    if (missing) {
      if (element.required) {
        errors.push(
          createValidationError('required', path, 'Required value is missing.', origin),
        );
      }
      continue;
    }
    checkElementValue(value, element, path, origin, codeLists, errors);
  }
}

function checkLoopNode(
  def: LoopDef,
  container: JsonValue | undefined,
  basePath: string,
  codeLists: ReadonlyMap<string, CodeList>,
  errors: ValidationError[],
): void {
  for (const target of targetsFor(def.jsonPath, container, basePath)) {
    if (!isObject(target.value)) continue;
    checkNodes(def.segments, target.value, target.path, codeLists, errors);
  }
}

/**
 * Resolves the containers a node's `jsonPath` addresses, relative to the
 * enclosing container. An array path fans out over every entry present.
 */
function targetsFor(
  jsonPath: string | undefined,
  container: JsonValue | undefined,
  basePath: string,
): PathMatch[] {
  if (!jsonPath) return [{ path: basePath, value: container, present: container !== undefined }];
  const wildcarded = jsonPath.endsWith('[]') ? `${jsonPath.slice(0, -2)}[*]` : jsonPath;
  return resolvePath(container, wildcarded).map((match) => ({
    ...match,
    path: basePath.length === 0 ? match.path : `${basePath}.${match.path}`,
  }));
}

/* ------------------------------------------------------------------ *
 * Pass 2 — conditional rules
 * ------------------------------------------------------------------ */

function textOf(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'object') return '';
  return String(value);
}

/**
 * Whether a match counts as "there" for a `required` rule.
 *
 * Objects and arrays count when they hold something: a path such as
 * `header.references[]` addresses objects, and those stringify to nothing, so
 * a text-only test would call every one of them absent.
 */
function isPresentValue(match: PathMatch): boolean {
  const value = match.value;
  if (!match.present || value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return textOf(value) !== '';
}

/** Evaluates a predicate against one already-resolved match. */
function predicateHolds(predicate: PathPredicate, match: PathMatch): boolean {
  const value = match.value;
  const text = textOf(value);

  if (predicate.exists !== undefined) {
    const exists = match.present && value !== undefined && value !== null;
    if (exists !== predicate.exists) return false;
  }
  if (predicate.nonEmpty !== undefined) {
    const nonEmpty = match.present && text !== '';
    if (nonEmpty !== predicate.nonEmpty) return false;
  }
  if (predicate.equals !== undefined && text !== predicate.equals) return false;
  if (predicate.notEquals !== undefined && text === predicate.notEquals) return false;
  if (predicate.in !== undefined && !predicate.in.includes(text)) return false;
  if (predicate.matches !== undefined) {
    try {
      if (!new RegExp(`^(?:${predicate.matches})$`).test(text)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function evaluateThen(
  rule: ConditionalRule,
  then: ThenClause,
  document: JsonObject,
  errors: ValidationError[],
): void {
  const severity = rule.severity ?? 'error';
  const requirement = then.condition ?? rule.description ?? rule.id;
  const matches = resolvePath(document, wildcardize(then.path));

  const fail = (path: string, message: string, extra: Record<string, string> = {}): void => {
    errors.push(
      createValidationError('conditional', path, message, {
        severity,
        ruleId: rule.id,
        ...extra,
      }),
    );
  };

  switch (then.rule) {
    case 'required': {
      const satisfied = matches.some((match) => isPresentValue(match));
      if (!satisfied) fail(matches[0]?.path ?? then.path, `${requirement} is required here.`);
      return;
    }
    case 'forbidden': {
      for (const match of matches) {
        if (match.present && textOf(match.value) !== '') {
          fail(match.path, `${requirement} must not be present here.`, {
            actual: textOf(match.value),
          });
        }
      }
      return;
    }
    case 'equals': {
      for (const match of matches) {
        if (textOf(match.value) !== then.value) {
          fail(match.path, `${requirement}: expected "${then.value}".`, {
            expected: String(then.value),
            actual: textOf(match.value),
          });
        }
      }
      return;
    }
    case 'in': {
      const allowed = then.values ?? [];
      for (const match of matches) {
        if (!allowed.includes(textOf(match.value))) {
          fail(match.path, `${requirement}: value is not allowed here.`, {
            expected: allowed.join(', '),
            actual: textOf(match.value),
          });
        }
      }
      return;
    }
    case 'matches': {
      for (const match of matches) {
        const text = textOf(match.value);
        let ok = true;
        try {
          ok = new RegExp(`^(?:${then.pattern ?? '.*'})$`).test(text);
        } catch {
          ok = true;
        }
        if (!ok) {
          fail(match.path, `${requirement}: value does not match the required pattern.`, {
            expected: String(then.pattern),
            actual: text,
          });
        }
      }
      return;
    }
    case 'min_items': {
      const minItems = then.minItems ?? 1;
      const value = resolvePath(document, then.path.replace(/\[\]$/, ''))[0]?.value;
      const count = Array.isArray(value) ? value.length : 0;
      if (count < minItems) {
        fail(
          then.path.replace(/\[\]$/, ''),
          `${requirement}: at least ${minItems} entries are required, found ${count}.`,
          { expected: String(minItems), actual: String(count) },
        );
      }
      return;
    }
    case 'any_match': {
      const predicate = then.anyMatch;
      if (!predicate) return;
      const container = then.path.replace(/\[\]$/, '').replace(/\[\*\]$/, '');
      const holds = matches.some((match) =>
        match.value === undefined
          ? false
          : resolvePath(match.value, predicate.path).some((inner) =>
              predicateHolds(predicate, inner),
            ),
      );
      if (!holds) fail(container, `${requirement} is required here.`);
      return;
    }
  }
}

function evaluateConditionalRule(
  rule: ConditionalRule,
  document: JsonObject,
  errors: ValidationError[],
): void {
  const ifPattern = wildcardize(rule.if.path);
  const thenPattern = wildcardize(rule.then.path);
  const ifMatches = resolvePath(document, ifPattern);

  // A wildcard shared by both paths scopes the `then` clause to each matching
  // element: `line_items[*].kind == "X"` checks each line item on its own,
  // rather than asking whether *any* line item satisfies the `then`.
  const scoped = ifPattern.includes('[*]') && thenPattern.includes('[*]');

  if (!scoped) {
    if (ifMatches.some((match) => predicateHolds(rule.if, match))) {
      evaluateThen(rule, rule.then, document, errors);
    }
    return;
  }

  for (const match of ifMatches) {
    if (!predicateHolds(rule.if, match)) continue;
    const thenPath = scopeThenPath(ifPattern, match.path, thenPattern);
    evaluateThen(rule, { ...rule.then, path: thenPath }, document, errors);
  }
}

/** Normalises the `foo[]` shorthand into an explicit `foo[*]` wildcard. */
function wildcardize(path: string): string {
  return path.replace(/\[\]/g, '[*]');
}

function keyOf(step: string): string {
  const bracket = step.indexOf('[');
  return bracket === -1 ? step : step.slice(0, bracket);
}

/**
 * Rewrites every wildcard the `then` path shares with the `if` path to the
 * concrete index the `if` clause actually matched.
 *
 * Both paths are walked in step for as long as their keys agree; each shared
 * step that carries an index takes the concrete one from the matched path.
 * This is what makes a doubly-nested rule such as
 * `line_items[*].charges[*].x` -> `line_items[*].charges[*].y` land on
 * `line_items[0].charges[1].y` rather than on the whole `charges` array.
 */
function scopeThenPath(ifPattern: string, concreteIfPath: string, thenPattern: string): string {
  const ifSteps = ifPattern.split('.');
  const thenSteps = thenPattern.split('.');
  const concreteSteps = concreteIfPath.split('.');
  const scoped = [...thenSteps];

  const shared = Math.min(ifSteps.length, thenSteps.length, concreteSteps.length);
  for (let i = 0; i < shared; i += 1) {
    if (keyOf(ifSteps[i] as string) !== keyOf(thenSteps[i] as string)) break;
    // Only steps that actually index into an array need substituting.
    if ((thenSteps[i] as string).includes('[')) scoped[i] = concreteSteps[i] as string;
  }
  return scoped.join('.');
}

/* ------------------------------------------------------------------ *
 * Entry point
 * ------------------------------------------------------------------ */

/** Validates a projected document against a resolved mapping. */
export function validate(
  document: JsonObject,
  mapping: ResolvedMapping,
  options: ValidateOptions = {},
): ValidationError[] {
  const errors: ValidationError[] = [];
  checkNodes(mapping.root, document, '', mapping.codeLists, errors);

  if (!options.skipConditionalRules) {
    for (const rule of mapping.conditionalRules ?? []) {
      evaluateConditionalRule(rule, document, errors);
    }
  }
  return errors;
}
