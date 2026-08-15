/**
 * The inverse of ast-builder: mapping -> segments.
 *
 * Used for two things: producing a conforming sample document for a mapping
 * (useful for partner onboarding and as a round-trip test of the whole engine),
 * and producing deliberately broken documents to prove the validator actually
 * catches what it claims to.
 *
 * Pure and deterministic: no clock, no randomness. Values come from the
 * mapping's own `example` hints, its code lists, and type-driven defaults.
 */

import type { CodeList } from '../entities/code-list';
import type {
  ConditionalRule,
  ElementDef,
  LoopDef,
  MappingNodeDef,
  PathPredicate,
  ResolvedMapping,
  SegmentDef,
} from '../entities/mapping';
import type { OutboundSegment } from './serializer';

export interface GenerateOptions {
  /**
   * Emit optional segments and loops too, not just the required minimum.
   * Useful for showing a partner everything a mapping supports.
   */
  readonly includeOptional?: boolean;
  /** How many iterations to emit for a loop that allows several. */
  readonly loopIterations?: number;
  /** Fill optional elements as well as required ones. */
  readonly includeOptionalElements?: boolean;
}

/** Every defect kind the invalid-document generator can inject. */
export type DefectKind =
  /** Drop a required element's value. */
  | 'missing_required_element'
  /** Put a value outside the element's code list. */
  | 'invalid_code'
  /** Put a non-numeric value in a numeric element. */
  | 'invalid_type'
  /** Put a wrongly-shaped value in a formatted element. */
  | 'invalid_format'
  /** Exceed an element's maxLength. */
  | 'too_long'
  /** Remove a required segment entirely. */
  | 'missing_required_segment'
  /** Repeat a segment past its maxOccurs. */
  | 'too_many_occurrences'
  /** Insert a segment the mapping does not define. */
  | 'unexpected_segment'
  /** Move a segment out of its mapped order. */
  | 'out_of_order_segment';

/** A defect that was actually injected, so tests can assert on it. */
export interface InjectedDefect {
  readonly kind: DefectKind;
  /** Mapping path of the node affected, e.g. `ITEM_LOOP/ITM`. */
  readonly at: string;
  readonly segmentTag: string;
  readonly elementPosition?: number;
  readonly field?: string;
  readonly description: string;
}

export interface GenerateResult {
  readonly segments: readonly OutboundSegment[];
  readonly defects: readonly InjectedDefect[];
}

/* ------------------------------------------------------------------ *
 * Value synthesis
 * ------------------------------------------------------------------ */

const SAMPLE_BY_TYPE: Record<string, string> = {
  string: 'SAMPLE',
  id: 'ID',
  number: '1',
  integer: '1',
  date: '20000101',
  time: '0000',
};

/** Produces a value that satisfies every constraint declared on an element. */
export function sampleValue(
  element: ElementDef,
  codeLists: ReadonlyMap<string, CodeList>,
): string {
  if (element.example !== undefined) return element.example;

  const codes = element.codes ?? codeLists.get(element.codesRef ?? '')?.codes.map((c) => c.code);
  if (codes && codes.length > 0) return codes[0] as string;

  if (element.format !== undefined) {
    const formatted = valueForFormat(element.format);
    if (formatted !== undefined) return formatted;
  }

  let value = SAMPLE_BY_TYPE[element.type ?? 'string'] ?? 'SAMPLE';

  // Respect declared lengths, but never at the cost of the declared type.
  if (element.minLength !== undefined && value.length < element.minLength) {
    const filler = element.type === 'number' || element.type === 'integer' ? '0' : 'X';
    value = value.padEnd(element.minLength, filler);
  }
  if (element.maxLength !== undefined && value.length > element.maxLength) {
    value = value.slice(0, element.maxLength);
  }
  return value;
}

function valueForFormat(format: string): string | undefined {
  switch (format) {
    case 'CCYYMMDD':
      return '20000101';
    case 'YYMMDD':
      return '000101';
    case 'HHMM':
      return '0000';
    case 'HHMMSS':
      return '000000';
    default:
      return undefined;
  }
}

/* ------------------------------------------------------------------ *
 * Segment construction
 * ------------------------------------------------------------------ */

function buildSegment(
  def: SegmentDef,
  codeLists: ReadonlyMap<string, CodeList>,
  options: GenerateOptions,
  overrides: ReadonlyMap<number, string> = new Map(),
): OutboundSegment {
  const highest = def.elements.reduce((max, e) => Math.max(max, e.position), 0);
  const values: string[] = new Array<string>(highest).fill('');

  for (const element of def.elements) {
    const index = element.position - 1;
    if (overrides.has(element.position)) {
      values[index] = overrides.get(element.position) as string;
      continue;
    }
    const wanted = element.required === true || options.includeOptionalElements === true;
    if (!wanted) continue;

    const value = sampleValue(element, codeLists);
    // A composite element gathers its components into one value.
    values[index] =
      element.component === undefined
        ? value
        : joinComponent(values[index] ?? '', element.component, value);
  }

  return { tag: def.segment, elements: values };
}

function joinComponent(existing: string, component: number, value: string): string {
  const parts = existing.length > 0 ? existing.split(':') : [];
  while (parts.length < component) parts.push('');
  parts[component - 1] = value;
  return parts.join(':');
}

function pathOf(parent: string, name: string): string {
  return parent.length === 0 ? name : `${parent}/${name}`;
}

function occurrencesFor(
  def: { minOccurs: number; maxOccurs: number },
  options: GenerateOptions,
): number {
  const wanted = options.includeOptional ? Math.max(def.minOccurs, options.loopIterations ?? 1) : def.minOccurs;
  return Math.max(0, Math.min(wanted, def.maxOccurs));
}

/**
 * One generated segment together with the mapping node that produced it.
 *
 * Defect injection reorders and deletes segments, so slots carry a stable `id`
 * rather than relying on array positions, which shift under every splice.
 */
interface Slot {
  readonly id: number;
  segment: OutboundSegment;
  readonly def: SegmentDef;
  readonly path: string;
}

function generateSlots(
  nodes: readonly MappingNodeDef[],
  mapping: ResolvedMapping,
  options: GenerateOptions,
  parentPath: string,
  counter: { next: number },
  into: Slot[],
): void {
  for (const node of nodes) {
    if (node.kind === 'segment') {
      const count = occurrencesFor(node, options);
      for (let i = 0; i < count; i += 1) {
        into.push({
          id: counter.next++,
          segment: buildSegment(node, mapping.codeLists, options),
          def: node,
          path: pathOf(parentPath, node.segment),
        });
      }
    } else {
      generateLoopSlots(node, mapping, options, parentPath, counter, into);
    }
  }
}

function generateLoopSlots(
  def: LoopDef,
  mapping: ResolvedMapping,
  options: GenerateOptions,
  parentPath: string,
  counter: { next: number },
  into: Slot[],
): void {
  const iterations = occurrencesFor(def, options);
  for (let i = 0; i < iterations; i += 1) {
    generateSlots(def.segments, mapping, options, pathOf(parentPath, def.loop), counter, into);
  }
}

function slotsFor(mapping: ResolvedMapping, options: GenerateOptions): Slot[] {
  const slots: Slot[] = [];
  generateSlots(mapping.root, mapping, options, '', { next: 0 }, slots);
  return slots;
}

/** Generates the body segments of a document that conforms to the mapping. */
export function generateValid(
  mapping: ResolvedMapping,
  options: GenerateOptions = {},
): OutboundSegment[] {
  return slotsFor(mapping, options).map((slot) => slot.segment);
}

/* ------------------------------------------------------------------ *
 * Defect injection
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * Locating elements by their projected JSON path
 * ------------------------------------------------------------------ */

/** Where an element ends up in the projected JSON, and what produced it. */
export interface ElementLocation {
  /** Projected path with `[*]` for arrays, e.g. `line_items[*].unit_price`. */
  readonly path: string;
  readonly segment: SegmentDef;
  readonly element: ElementDef;
}

/** Normalises the `foo[]` mapping shorthand to the `foo[*]` rules use. */
function normalizePath(path: string): string {
  return path.replace(/\[\]/g, '[*]');
}

function joinPath(base: string, step: string): string {
  if (!step) return base;
  return base.length === 0 ? step : `${base}.${step}`;
}

/**
 * Indexes every element by the JSON path it projects to.
 *
 * This is what lets a conditional rule — which is written against the projected
 * JSON — be traced back to the segment and element that produce it, without
 * anything here knowing what those fields mean.
 */
export function locateElements(mapping: ResolvedMapping): ElementLocation[] {
  const found: ElementLocation[] = [];

  const walk = (nodes: readonly MappingNodeDef[], base: string): void => {
    for (const node of nodes) {
      if (node.kind === 'loop') {
        walk(node.segments, joinPath(base, normalizePath(node.jsonPath)));
        continue;
      }
      const container = node.jsonPath ? joinPath(base, normalizePath(node.jsonPath)) : base;
      for (const element of node.elements) {
        found.push({ path: joinPath(container, element.field), segment: node, element });
      }
    }
  };

  walk(mapping.root, '');
  return found;
}

/* ------------------------------------------------------------------ *
 * Conditional rule violations
 * ------------------------------------------------------------------ */

export interface RuleViolationResult {
  readonly segments: readonly OutboundSegment[];
  /** What was changed to make the rule fire. */
  readonly description: string;
}

/** A value from the element's own code list that is *not* `avoid`. */
function otherCode(
  element: ElementDef,
  codeLists: ReadonlyMap<string, CodeList>,
  avoid: string,
): string | undefined {
  const codes = element.codes ?? codeLists.get(element.codesRef ?? '')?.codes.map((c) => c.code);
  return codes?.find((code) => code !== avoid);
}

/** The value that makes an `if` predicate true, when one can be determined. */
function triggerValue(
  predicate: PathPredicate,
  element: ElementDef,
  codeLists: ReadonlyMap<string, CodeList>,
): string | undefined {
  if (predicate.equals !== undefined) return predicate.equals;
  if (predicate.in && predicate.in.length > 0) return predicate.in[0];
  if (predicate.exists === true || predicate.nonEmpty === true) {
    return sampleValue(element, codeLists);
  }
  if (predicate.notEquals !== undefined) {
    return otherCode(element, codeLists, predicate.notEquals) ?? 'OTHER';
  }
  return undefined;
}

/**
 * Builds a document that trips one specific conditional rule.
 *
 * Generic by construction: the rule is read from the mapping, its `if` path is
 * traced back to the element that produces it, and that element is set to a
 * triggering value while the `then` clause is left unsatisfied. Nothing here
 * knows what any particular rule means.
 *
 * Returns undefined when the rule cannot be tripped this way — a rule whose
 * `if` path is not produced by any element, or whose predicate has no single
 * satisfying value. Reporting that honestly is better than emitting a document
 * that does not actually demonstrate the rule.
 */
export function generateRuleViolation(
  mapping: ResolvedMapping,
  rule: ConditionalRule,
  options: GenerateOptions = {},
): RuleViolationResult | undefined {
  const locations = locateElements(mapping);
  const ifPath = normalizePath(rule.if.path);
  const ifTarget = locations.find((l) => l.path === ifPath);
  if (!ifTarget) return undefined;

  const value = triggerValue(rule.if, ifTarget.element, mapping.codeLists);
  if (value === undefined) return undefined;

  // A `forbidden` rule needs its target present to be violated; every other
  // kind needs it absent, which the minimal document already gives us.
  const wantsOptional =
    options.includeOptional ?? (rule.then.rule === 'forbidden' || rule.then.rule === 'equals');
  const build = (includeOptional: boolean): Slot[] =>
    slotsFor(mapping, { ...options, includeOptional, includeOptionalElements: includeOptional });

  let slots = build(wantsOptional);
  // The triggering element may live in an optional structure the minimal
  // document leaves out; fall back to the full one so there is something to set.
  if (!slots.some((slot) => slot.def === ifTarget.segment)) slots = build(true);

  const ifSlot = slots.find((slot) => slot.def === ifTarget.segment);
  if (!ifSlot) return undefined;

  ifSlot.segment = withElement(ifSlot.segment, ifTarget.element.position, value);
  const notes = [`set ${ifTarget.path} to "${value}"`];

  // Now make sure the `then` clause is genuinely unsatisfied.
  const thenPath = normalizePath(rule.then.path);
  const clear = (path: string, replacement?: string): boolean => {
    const target = locations.find((l) => l.path === path);
    if (!target) return false;
    const slot = slots.find((s) => s.def === target.segment);
    if (!slot) return false;
    slot.segment = withElement(slot.segment, target.element.position, replacement ?? '');
    notes.push(
      replacement === undefined ? `cleared ${path}` : `set ${path} to "${replacement}"`,
    );
    return true;
  };

  switch (rule.then.rule) {
    case 'any_match': {
      const inner = rule.then.anyMatch;
      if (inner) {
        const full = joinPath(thenPath, normalizePath(inner.path));
        const target = locations.find((l) => l.path === full);
        // Leave a value that is valid in its own right but is not the one the
        // rule demands, so the only error reported is the conditional one.
        const wrong =
          target && inner.equals !== undefined
            ? otherCode(target.element, mapping.codeLists, inner.equals)
            : undefined;
        clear(full, wrong);
      }
      break;
    }
    case 'required':
      clear(thenPath);
      break;
    case 'forbidden':
      clear(thenPath, sampleValueAt(locations, thenPath, mapping.codeLists));
      break;
    case 'equals':
    case 'in':
    case 'matches': {
      const target = locations.find((l) => l.path === thenPath);
      const wrong =
        target && rule.then.value !== undefined
          ? otherCode(target.element, mapping.codeLists, rule.then.value)
          : undefined;
      clear(thenPath, wrong ?? 'ZZ');
      break;
    }
    case 'min_items':
      break;
  }

  return {
    segments: slots.map((slot) => slot.segment),
    description: `${rule.id}: ${notes.join('; ')}.`,
  };
}

function sampleValueAt(
  locations: readonly ElementLocation[],
  path: string,
  codeLists: ReadonlyMap<string, CodeList>,
): string {
  const target = locations.find((l) => l.path === path);
  return target ? sampleValue(target.element, codeLists) : 'SAMPLE';
}

/* ------------------------------------------------------------------ *
 * Defect injection
 * ------------------------------------------------------------------ */

/**
 * Tracks what has already been broken, so each defect stays independently
 * observable.
 *
 * Element defects may share a segment as long as they target different
 * elements. Structural defects (delete, duplicate, move) claim a whole segment,
 * because damaging a segment that is about to be deleted would hide the damage.
 */
class Damage {
  private readonly segments = new Set<number>();
  private readonly elements = new Set<string>();

  claimSegment(id: number): void {
    this.segments.add(id);
  }

  claimElement(id: number, position: number): void {
    this.elements.add(`${id}:${position}`);
  }

  segmentIsFree(id: number): boolean {
    return !this.segments.has(id);
  }

  elementIsFree(id: number, position: number): boolean {
    return !this.elements.has(`${id}:${position}`);
  }
}

/** Finds the first (segment, element) pair matching a predicate and untouched. */
function findElementTarget(
  slots: readonly Slot[],
  damage: Damage,
  predicate: (element: ElementDef) => boolean,
): { slot: Slot; element: ElementDef } | undefined {
  for (const slot of slots) {
    if (!damage.segmentIsFree(slot.id)) continue;
    for (const element of slot.def.elements) {
      if (!predicate(element)) continue;
      if (!damage.elementIsFree(slot.id, element.position)) continue;
      return { slot, element };
    }
  }
  return undefined;
}

/** Finds the first wholly untouched segment matching a predicate. */
function findSegmentTarget(
  slots: readonly Slot[],
  damage: Damage,
  predicate: (slot: Slot) => boolean,
): Slot | undefined {
  return slots.find((slot) => damage.segmentIsFree(slot.id) && predicate(slot));
}

/** Duplicating a segment with a huge maxOccurs would emit a huge document. */
const MAX_DUPLICATION = 10;

/**
 * Generates a document that violates the mapping in the requested ways.
 *
 * Each requested defect is applied to the first place in the document where it
 * is actually possible; a defect with nowhere to land is skipped rather than
 * faked, and the returned `defects` list says what really happened.
 */
export function generateInvalid(
  mapping: ResolvedMapping,
  kinds: readonly DefectKind[],
  options: GenerateOptions = {},
): GenerateResult {
  const slots = slotsFor(mapping, options);
  const damage = new Damage();
  const defects: InjectedDefect[] = [];

  for (const kind of kinds) {
    const applied = applyDefect(kind, slots, mapping, damage);
    if (applied) defects.push(applied);
  }

  return { segments: slots.map((slot) => slot.segment), defects };
}

function applyDefect(
  kind: DefectKind,
  slots: Slot[],
  mapping: ResolvedMapping,
  damage: Damage,
): InjectedDefect | undefined {
  switch (kind) {
    case 'missing_required_element':
      return breakElement(
        slots,
        damage,
        (e) => e.required === true,
        () => '',
        (element) => `Cleared required element ${element.position} ("${element.field}").`,
        kind,
      );

    case 'invalid_code':
      return breakElement(
        slots,
        damage,
        (e) =>
          e.codes !== undefined ||
          (e.codesRef !== undefined && mapping.codeLists.has(e.codesRef)),
        () => 'ZZZ',
        (element) =>
          `Set element ${element.position} ("${element.field}") to a value outside its code list.`,
        kind,
      );

    case 'invalid_type':
      return breakElement(
        slots,
        damage,
        (e) => (e.type === 'number' || e.type === 'integer') && e.codes === undefined,
        () => 'NOTANUMBER',
        (element) =>
          `Set numeric element ${element.position} ("${element.field}") to a non-numeric value.`,
        kind,
      );

    case 'invalid_format':
      return breakElement(
        slots,
        damage,
        (e) => e.format !== undefined,
        () => '99',
        (element) =>
          `Set element ${element.position} ("${element.field}") to a value that breaks format ${element.format}.`,
        kind,
      );

    case 'too_long':
      return breakElement(
        slots,
        damage,
        (e) => e.maxLength !== undefined,
        (element) => 'X'.repeat((element.maxLength ?? 1) + 5),
        (element) =>
          `Set element ${element.position} ("${element.field}") longer than its maxLength of ${element.maxLength}.`,
        kind,
      );

    case 'missing_required_segment': {
      const slot = findSegmentTarget(slots, damage, (s) => s.def.minOccurs > 0);
      if (!slot) return undefined;
      damage.claimSegment(slot.id);
      slots.splice(slots.indexOf(slot), 1);
      return {
        kind,
        at: slot.path,
        segmentTag: slot.def.segment,
        description: `Removed required segment "${slot.def.segment}".`,
      };
    }

    case 'too_many_occurrences': {
      const slot = findSegmentTarget(
        slots,
        damage,
        (s) => s.def.maxOccurs <= MAX_DUPLICATION,
      );
      if (!slot) return undefined;
      damage.claimSegment(slot.id);
      // One copy already exists, so maxOccurs more makes maxOccurs + 1 in all.
      const extras = Array.from({ length: slot.def.maxOccurs }, (_, i) => ({
        id: -(slot.id * 100 + i + 1),
        segment: slot.segment,
        def: slot.def,
        path: slot.path,
      }));
      for (const extra of extras) damage.claimSegment(extra.id);
      slots.splice(slots.indexOf(slot) + 1, 0, ...extras);
      return {
        kind,
        at: slot.path,
        segmentTag: slot.def.segment,
        description: `Repeated "${slot.def.segment}" past its maxOccurs of ${slot.def.maxOccurs}.`,
      };
    }

    case 'unexpected_segment': {
      const known = new Set(slots.map((s) => s.def.segment));
      const tag = ['ZZZ', 'QQQ', 'XXX'].find((t) => !known.has(t)) ?? 'ZZZ';
      const foreign: Slot = {
        id: -1,
        segment: { tag, elements: ['unexpected'] },
        def: { kind: 'segment', segment: tag, minOccurs: 0, maxOccurs: 1, elements: [] },
        path: '(document)',
      };
      damage.claimSegment(foreign.id);
      slots.splice(Math.min(1, slots.length), 0, foreign);
      return {
        kind,
        at: '(document)',
        segmentTag: tag,
        description: `Inserted segment "${tag}", which the mapping does not define.`,
      };
    }

    case 'out_of_order_segment': {
      // Moving a segment to the end puts it long past its mapped slot.
      const slot = findSegmentTarget(slots, damage, () => true);
      if (!slot || slots.length < 2) return undefined;
      damage.claimSegment(slot.id);
      slots.splice(slots.indexOf(slot), 1);
      slots.push(slot);
      return {
        kind,
        at: slot.path,
        segmentTag: slot.def.segment,
        description: `Moved "${slot.def.segment}" to the end of the document, out of its mapped order.`,
      };
    }
  }
}

function breakElement(
  slots: readonly Slot[],
  damage: Damage,
  predicate: (element: ElementDef) => boolean,
  valueFor: (element: ElementDef) => string,
  describe: (element: ElementDef) => string,
  kind: DefectKind,
): InjectedDefect | undefined {
  const target = findElementTarget(slots, damage, predicate);
  if (!target) return undefined;

  const { slot, element } = target;
  damage.claimElement(slot.id, element.position);
  slot.segment = withElement(slot.segment, element.position, valueFor(element));

  return {
    kind,
    at: slot.path,
    segmentTag: slot.def.segment,
    elementPosition: element.position,
    field: element.field,
    description: describe(element),
  };
}

function withElement(
  segment: OutboundSegment,
  position: number,
  value: string,
): OutboundSegment {
  const elements = [...segment.elements];
  while (elements.length < position) elements.push('');
  elements[position - 1] = value;
  return { tag: segment.tag, elements };
}
