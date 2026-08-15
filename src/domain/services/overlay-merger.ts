/**
 * base mapping + partner overlay -> resolved mapping.
 *
 * A partner overlay may only ever *tighten* a base mapping. That single rule is
 * what makes overlays safe to accept from outside: a document that satisfies a
 * partner overlay always also satisfies the base mapping, so the base stays the
 * contract everyone can rely on.
 *
 * Concretely, an overlay may not:
 *   - lower minOccurs below the base
 *   - raise maxOccurs above the base
 *   - turn a `required: true` element optional
 *   - widen a code list (add codes the base does not allow, or replace a
 *     referenced list with one that is not a subset)
 *   - relax minLength/maxLength
 *   - change an element's type or format
 *   - introduce loops, segments or elements the base does not define
 *
 * Everything here is pure: two already-parsed objects in, one merged object or
 * a thrown MappingError out. Loading files is somebody else's job.
 */

import type { CodeList } from '../entities/code-list';
import type {
  ConditionalRule,
  ElementDef,
  LoopDef,
  MappingDef,
  MappingNodeDef,
  OverlayDef,
  OverlayElementDef,
  OverlayLoopDef,
  OverlayNodeDef,
  OverlaySegmentDef,
  ResolvedMapping,
  SegmentDef,
} from '../entities/mapping';
import { MappingError } from '../errors/mapping-error';

function nameOf(node: MappingNodeDef | OverlayNodeDef): string {
  return node.kind === 'segment' ? node.segment : node.loop;
}

function at(path: string, node: MappingNodeDef | OverlayNodeDef): string {
  const name = nameOf(node);
  return path.length === 0 ? name : `${path}/${name}`;
}

/** Merges a partner overlay into a base mapping, or throws MappingError. */
export function mergeOverlay(base: MappingDef, overlay: OverlayDef): MappingDef {
  if (overlay.transactionSet !== base.transactionSet) {
    throw new MappingError(
      'overlay_transaction_set_mismatch',
      `Overlay targets transaction set "${overlay.transactionSet}" but the base mapping is "${base.transactionSet}".`,
    );
  }
  if (overlay.version !== undefined && overlay.version !== base.version) {
    throw new MappingError(
      'overlay_version_mismatch',
      `Overlay targets version "${overlay.version}" but the base mapping is "${base.version}".`,
    );
  }

  const root = overlay.root ? mergeNodes(base.root, overlay.root, '') : base.root;
  const conditionalRules = mergeConditionalRules(base, overlay);

  return {
    ...base,
    root,
    ...(conditionalRules.length > 0 ? { conditionalRules } : {}),
  };
}

/**
 * Overlays may add conditional rules and may override a base rule by id, but
 * may never drop one: the merged set always contains every base rule id.
 */
function mergeConditionalRules(base: MappingDef, overlay: OverlayDef): ConditionalRule[] {
  const merged = new Map<string, ConditionalRule>();
  for (const rule of base.conditionalRules ?? []) merged.set(rule.id, rule);
  for (const rule of overlay.conditionalRules ?? []) merged.set(rule.id, rule);
  return [...merged.values()];
}

function mergeNodes(
  baseNodes: readonly MappingNodeDef[],
  overlayNodes: readonly OverlayNodeDef[],
  path: string,
): MappingNodeDef[] {
  const merged = [...baseNodes];

  for (const overlayNode of overlayNodes) {
    const index = merged.findIndex(
      (node) => node.kind === overlayNode.kind && nameOf(node) === nameOf(overlayNode),
    );
    if (index === -1) {
      throw new MappingError(
        'overlay_unknown_node',
        `Overlay refers to ${overlayNode.kind} "${nameOf(overlayNode)}", which the base mapping does not define.`,
        at(path, overlayNode),
      );
    }

    const baseNode = merged[index]!;
    merged[index] =
      baseNode.kind === 'segment'
        ? mergeSegment(baseNode, overlayNode as OverlaySegmentDef, path)
        : mergeLoop(baseNode, overlayNode as OverlayLoopDef, path);
  }

  return merged;
}

function mergeOccurrences(
  base: { minOccurs: number; maxOccurs: number },
  overlay: { minOccurs?: number; maxOccurs?: number },
  where: string,
  label: string,
): { minOccurs: number; maxOccurs: number } {
  const minOccurs = overlay.minOccurs ?? base.minOccurs;
  const maxOccurs = overlay.maxOccurs ?? base.maxOccurs;

  if (minOccurs < base.minOccurs) {
    throw new MappingError(
      'overlay_loosens_min_occurs',
      `Overlay lowers minOccurs for ${label} from ${base.minOccurs} to ${minOccurs}; an overlay may only tighten the base mapping.`,
      where,
    );
  }
  if (maxOccurs > base.maxOccurs) {
    throw new MappingError(
      'overlay_loosens_max_occurs',
      `Overlay raises maxOccurs for ${label} from ${base.maxOccurs} to ${maxOccurs}; an overlay may only tighten the base mapping.`,
      where,
    );
  }
  if (minOccurs > maxOccurs) {
    throw new MappingError(
      'overlay_impossible_occurrences',
      `Overlay leaves ${label} with minOccurs ${minOccurs} greater than maxOccurs ${maxOccurs}.`,
      where,
    );
  }

  return { minOccurs, maxOccurs };
}

function mergeSegment(
  base: SegmentDef,
  overlay: OverlaySegmentDef,
  path: string,
): SegmentDef {
  const where = at(path, overlay);
  const occurrences = mergeOccurrences(base, overlay, where, `segment "${base.segment}"`);
  const elements = overlay.elements
    ? mergeElements(base.elements, overlay.elements, where)
    : base.elements;

  return { ...base, ...occurrences, elements };
}

function mergeLoop(base: LoopDef, overlay: OverlayLoopDef, path: string): LoopDef {
  const where = at(path, overlay);
  const occurrences = mergeOccurrences(base, overlay, where, `loop "${base.loop}"`);
  const segments = overlay.segments
    ? mergeNodes(base.segments, overlay.segments, where)
    : base.segments;

  return { ...base, ...occurrences, segments };
}

function elementKey(def: { position: number; component?: number }): string {
  return def.component === undefined ? `${def.position}` : `${def.position}.${def.component}`;
}

function mergeElements(
  baseElements: readonly ElementDef[],
  overlayElements: readonly OverlayElementDef[],
  where: string,
): ElementDef[] {
  const merged = [...baseElements];

  for (const overlayElement of overlayElements) {
    const index = merged.findIndex((e) => elementKey(e) === elementKey(overlayElement));
    if (index === -1) {
      throw new MappingError(
        'overlay_unknown_element',
        `Overlay refers to element ${elementKey(overlayElement)}, which the base mapping does not define.`,
        where,
      );
    }
    merged[index] = mergeElement(merged[index]!, overlayElement, where);
  }

  return merged;
}

function mergeElement(
  base: ElementDef,
  overlay: OverlayElementDef,
  where: string,
): ElementDef {
  const elementAt = `${where}[${elementKey(base)}]`;

  if (overlay.required === false && base.required === true) {
    throw new MappingError(
      'overlay_removes_required',
      `Overlay makes required element "${base.field}" optional; an overlay may only tighten the base mapping.`,
      elementAt,
    );
  }
  if (overlay.type !== undefined && base.type !== undefined && overlay.type !== base.type) {
    throw new MappingError(
      'overlay_changes_type',
      `Overlay changes the type of "${base.field}" from "${base.type}" to "${overlay.type}"; an overlay may only tighten the base mapping.`,
      elementAt,
    );
  }
  if (
    overlay.format !== undefined &&
    base.format !== undefined &&
    overlay.format !== base.format
  ) {
    throw new MappingError(
      'overlay_changes_format',
      `Overlay changes the format of "${base.field}" from "${base.format}" to "${overlay.format}".`,
      elementAt,
    );
  }
  if (
    overlay.minLength !== undefined &&
    base.minLength !== undefined &&
    overlay.minLength < base.minLength
  ) {
    throw new MappingError(
      'overlay_loosens_min_length',
      `Overlay lowers minLength for "${base.field}" from ${base.minLength} to ${overlay.minLength}.`,
      elementAt,
    );
  }
  if (
    overlay.maxLength !== undefined &&
    base.maxLength !== undefined &&
    overlay.maxLength > base.maxLength
  ) {
    throw new MappingError(
      'overlay_loosens_max_length',
      `Overlay raises maxLength for "${base.field}" from ${base.maxLength} to ${overlay.maxLength}.`,
      elementAt,
    );
  }

  const codes = mergeCodes(base, overlay, elementAt);

  return {
    ...base,
    ...(overlay.required !== undefined ? { required: overlay.required } : {}),
    ...(overlay.type !== undefined ? { type: overlay.type } : {}),
    ...(overlay.format !== undefined ? { format: overlay.format } : {}),
    ...(overlay.minLength !== undefined ? { minLength: overlay.minLength } : {}),
    ...(overlay.maxLength !== undefined ? { maxLength: overlay.maxLength } : {}),
    ...codes,
  };
}

/**
 * An overlay may narrow the allowed values of an element but never widen them.
 *
 * A base element with no code restriction at all is the one case where an
 * overlay may introduce one: going from "anything" to "these five codes" is a
 * tightening.
 */
function mergeCodes(
  base: ElementDef,
  overlay: OverlayElementDef,
  where: string,
): Partial<ElementDef> {
  // An inline list can be checked right here, because both sides are literal.
  if (overlay.codes !== undefined) {
    const baseCodes = base.codes;
    if (baseCodes !== undefined) {
      const widened = overlay.codes.filter((code) => !baseCodes.includes(code));
      if (widened.length > 0) {
        throw new MappingError(
          'overlay_widens_codes',
          `Overlay adds code(s) ${widened.map((c) => `"${c}"`).join(', ')} to "${base.field}", which the base mapping does not allow.`,
          where,
        );
      }
    }
    // An inline list replaces a referenced one; narrowing against the
    // referenced list is verified by `checkCodeListNarrowing`.
    return { codes: [...overlay.codes], codesRef: undefined };
  }

  // Swapping in a different named list cannot be checked without both lists in
  // hand; `checkCodeListNarrowing` does that once they are resolved.
  if (overlay.codesRef !== undefined) {
    return { codesRef: overlay.codesRef, codes: undefined };
  }

  return {};
}

/**
 * Second half of the code list check, run once `codesRef` values are resolved.
 *
 * Kept separate from `mergeOverlay` because narrowing can only be verified with
 * the actual lists in hand, which the merge step does not have. The caller
 * (a use case) resolves the lists and then calls this.
 */
export function checkCodeListNarrowing(
  base: MappingDef,
  merged: MappingDef,
  codeLists: ReadonlyMap<string, CodeList>,
): void {
  const baseIndex = new Map<string, ElementDef>();
  indexElements(base.root, '', baseIndex);
  const mergedIndex = new Map<string, ElementDef>();
  indexElements(merged.root, '', mergedIndex);

  for (const [key, mergedElement] of mergedIndex) {
    const baseElement = baseIndex.get(key);
    if (!baseElement) continue;

    const before = codesOf(baseElement, codeLists);
    const after = codesOf(mergedElement, codeLists);
    if (!before || !after) continue;

    const widened = [...after].filter((code) => !before.has(code));
    if (widened.length > 0) {
      throw new MappingError(
        'overlay_widens_codes',
        `Overlay allows code(s) ${widened.map((c) => `"${c}"`).join(', ')} for "${mergedElement.field}", which the base mapping does not allow.`,
        key,
      );
    }
  }
}

function codesOf(
  element: ElementDef,
  codeLists: ReadonlyMap<string, CodeList>,
): Set<string> | undefined {
  if (element.codes) return new Set(element.codes);
  if (!element.codesRef) return undefined;
  const list = codeLists.get(element.codesRef);
  return list ? new Set(list.codes.map((entry) => entry.code)) : undefined;
}

function indexElements(
  nodes: readonly MappingNodeDef[],
  path: string,
  into: Map<string, ElementDef>,
): void {
  for (const node of nodes) {
    const here = at(path, node);
    if (node.kind === 'segment') {
      for (const element of node.elements) into.set(`${here}[${elementKey(element)}]`, element);
    } else {
      indexElements(node.segments, here, into);
    }
  }
}

/** Attaches resolved code lists to a mapping, producing a ResolvedMapping. */
export function resolveMapping(
  mapping: MappingDef,
  codeLists: ReadonlyMap<string, CodeList>,
  partner?: string,
): ResolvedMapping {
  return { ...mapping, codeLists, ...(partner ? { partner } : {}) };
}
