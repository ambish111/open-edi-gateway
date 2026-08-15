/**
 * The mapping model: the only place where a transaction set's shape is described.
 *
 * These are plain interfaces. They are deliberately unaware of YAML, of zod, and
 * of how a mapping is stored or loaded — `infrastructure/schema/mapping.schema.ts`
 * validates raw YAML and `adapters/repositories/yaml-mapping.repository.ts`
 * converts the validated shape into the types below.
 */

import type { CodeList } from './code-list';

/** Element value domains the validator understands. */
export type ElementType = 'string' | 'number' | 'integer' | 'date' | 'time' | 'id';

/** A single element position within a segment, bound to a JSON field name. */
export interface ElementDef {
  /** 1-based element position within the segment. */
  readonly position: number;
  /**
   * 1-based component position, when the element is a composite and this
   * definition addresses one component of it.
   */
  readonly component?: number;
  /** Field name written into the projected JSON object. */
  readonly field: string;
  readonly type?: ElementType;
  /** Format string for `date`/`time` types, e.g. `CCYYMMDD`, `HHMM`. */
  readonly format?: string;
  readonly required?: boolean;
  /** Reference into the code list registry; resolved at mapping load time. */
  readonly codesRef?: string;
  /** Inline code list, an alternative to `codesRef`. */
  readonly codes?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Value the generator emits for this element when producing a document. */
  readonly example?: string;
  readonly description?: string;
}

/** A segment slot in the mapping tree. */
export interface SegmentDef {
  readonly kind: 'segment';
  /** Segment tag this slot matches. */
  readonly segment: string;
  readonly minOccurs: number;
  readonly maxOccurs: number;
  /**
   * Where this segment's fields land in the projected JSON. A trailing `[]`
   * means "append an object to this array". Omitted means the fields merge into
   * the enclosing object.
   */
  readonly jsonPath?: string;
  readonly elements: readonly ElementDef[];
  readonly description?: string;
}

/** A repeating group of segments and nested loops. */
export interface LoopDef {
  readonly kind: 'loop';
  /** Loop identifier, used in diagnostics and AST nodes. */
  readonly loop: string;
  /** Segment tag whose appearance starts a new iteration. */
  readonly triggerSegment: string;
  readonly minOccurs: number;
  readonly maxOccurs: number;
  /** Target array (or object) for each iteration in the projected JSON. */
  readonly jsonPath: string;
  readonly segments: readonly MappingNodeDef[];
  readonly description?: string;
}

export type MappingNodeDef = SegmentDef | LoopDef;

/**
 * A predicate over the projected JSON.
 *
 * `path` may contain `[*]` wildcards, which fan the predicate out over every
 * element of the addressed array.
 */
export interface PathPredicate {
  readonly path: string;
  readonly equals?: string;
  readonly notEquals?: string;
  readonly in?: readonly string[];
  /** Regular expression source, anchored by the validator. */
  readonly matches?: string;
  readonly exists?: boolean;
  /** True: value must be present and not an empty string. */
  readonly nonEmpty?: boolean;
}

/** What must hold when a conditional rule's `if` clause matches. */
export type ThenRuleKind =
  | 'required'
  | 'forbidden'
  | 'equals'
  | 'in'
  | 'matches'
  | 'min_items'
  | 'any_match';

export interface ThenClause {
  readonly path: string;
  readonly rule: ThenRuleKind;
  /** Expected value for `equals`. */
  readonly value?: string;
  /** Allowed values for `in`. */
  readonly values?: readonly string[];
  /** Regular expression source for `matches`. */
  readonly pattern?: string;
  /** Minimum array length for `min_items`. */
  readonly minItems?: number;
  /**
   * For `any_match`: a predicate evaluated against each element of the array at
   * `path`. The predicate's own `path` is relative to that element.
   */
  readonly anyMatch?: PathPredicate;
  /** Human-readable statement of the requirement, surfaced in error messages. */
  readonly condition?: string;
}

export type RuleSeverity = 'error' | 'warning';

/** An if/then rule evaluated against the projected JSON document. */
export interface ConditionalRule {
  readonly id: string;
  readonly description?: string;
  readonly if: PathPredicate;
  readonly then: ThenClause;
  readonly severity?: RuleSeverity;
}

/** A complete transaction-set mapping, before code lists are attached. */
export interface MappingDef {
  readonly transactionSet: string;
  readonly version: string;
  readonly name: string;
  /**
   * Functional identifier for the group header when generating a document.
   * It belongs to the mapping rather than to code, because which code goes here
   * is a property of the transaction set.
   */
  readonly functionalCode?: string;
  readonly root: readonly MappingNodeDef[];
  readonly conditionalRules?: readonly ConditionalRule[];
}

/**
 * A partner overlay: a sparse tree addressed by loop id / segment tag that may
 * only tighten the base mapping.
 */
export interface OverlayElementDef {
  readonly position: number;
  readonly component?: number;
  readonly required?: boolean;
  readonly codes?: readonly string[];
  readonly codesRef?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly type?: ElementType;
  readonly format?: string;
}

export interface OverlaySegmentDef {
  readonly kind: 'segment';
  readonly segment: string;
  readonly minOccurs?: number;
  readonly maxOccurs?: number;
  readonly elements?: readonly OverlayElementDef[];
}

export interface OverlayLoopDef {
  readonly kind: 'loop';
  readonly loop: string;
  readonly minOccurs?: number;
  readonly maxOccurs?: number;
  readonly segments?: readonly OverlayNodeDef[];
}

export type OverlayNodeDef = OverlaySegmentDef | OverlayLoopDef;

export interface OverlayDef {
  /** Partner identifier this overlay applies to. */
  readonly partner: string;
  readonly transactionSet: string;
  readonly version?: string;
  readonly root?: readonly OverlayNodeDef[];
  /** Overlays may add conditional rules; they may never remove base rules. */
  readonly conditionalRules?: readonly ConditionalRule[];
}

/**
 * A mapping ready for use: overlays merged, `codesRef` values resolved against
 * the code list registry.
 */
export interface ResolvedMapping extends MappingDef {
  readonly codeLists: ReadonlyMap<string, CodeList>;
  /** Set when a partner overlay was merged into the base mapping. */
  readonly partner?: string;
}
