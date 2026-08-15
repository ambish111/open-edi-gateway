/**
 * zod schemas for the raw YAML shapes.
 *
 * Deliberately kept out of domain/: this is framework-specific validation of
 * untrusted input, and the domain should not have to care that mappings happen
 * to arrive as YAML today. The output types here mirror the YAML 1:1 — the
 * repository adapter converts them into the domain's `MappingDef`.
 *
 * The YAML is a little more forgiving than the domain model:
 *   - `maxOccurs` accepts the string `unbounded`
 *   - `elements` accepts a shorthand `{ position, field }` map
 *   - `rule: required_if` is accepted as an alias of `required`, since an `if`
 *     clause is what makes it conditional in the first place
 */

import { z } from 'zod';

/** X12 segment tags and loop ids: uppercase alphanumerics and underscores. */
const identifier = z.string().regex(/^[A-Z0-9_]+$/, 'must be an uppercase identifier');

const elementType = z.enum(['string', 'number', 'integer', 'date', 'time', 'id']);

/** `unbounded` is normalised to a large finite number by the repository. */
export const UNBOUNDED = 1_000_000;

const occurrence = z.union([
  z.number().int().nonnegative(),
  z.literal('unbounded').transform(() => UNBOUNDED),
]);

export const elementSchema = z
  .object({
    position: z.number().int().positive(),
    component: z.number().int().positive().optional(),
    field: z.string().min(1),
    type: elementType.optional(),
    format: z.string().optional(),
    required: z.boolean().optional(),
    codesRef: z.string().min(1).optional(),
    codes: z.array(z.string()).nonempty().optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().positive().optional(),
    example: z.string().optional(),
    description: z.string().optional(),
  })
  .strict()
  .refine((e) => !(e.codes && e.codesRef), {
    message: 'use either "codes" or "codesRef", not both',
  })
  .refine((e) => e.minLength === undefined || e.maxLength === undefined || e.minLength <= e.maxLength, {
    message: 'minLength must not exceed maxLength',
  });

const pathPredicateSchema = z
  .object({
    path: z.string().min(1),
    equals: z.string().optional(),
    notEquals: z.string().optional(),
    in: z.array(z.string()).nonempty().optional(),
    matches: z.string().optional(),
    exists: z.boolean().optional(),
    nonEmpty: z.boolean().optional(),
  })
  .strict()
  .refine(
    (p) =>
      p.equals !== undefined ||
      p.notEquals !== undefined ||
      p.in !== undefined ||
      p.matches !== undefined ||
      p.exists !== undefined ||
      p.nonEmpty !== undefined,
    { message: 'a condition needs at least one comparison (equals, in, exists, ...)' },
  );

const thenRuleKind = z.union([
  z.enum(['required', 'forbidden', 'equals', 'in', 'matches', 'min_items', 'any_match']),
  // `required_if` reads naturally in YAML; the `if` clause already makes it
  // conditional, so it means exactly `required`.
  z.literal('required_if').transform(() => 'required' as const),
]);

const thenClauseSchema = z
  .object({
    path: z.string().min(1),
    rule: thenRuleKind,
    value: z.string().optional(),
    values: z.array(z.string()).nonempty().optional(),
    pattern: z.string().optional(),
    minItems: z.number().int().nonnegative().optional(),
    anyMatch: pathPredicateSchema.optional(),
    /** Human-readable statement of the requirement, used in error messages. */
    condition: z.string().optional(),
  })
  .strict()
  .superRefine((then, ctx) => {
    if (then.rule === 'equals' && then.value === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'rule "equals" needs a "value"' });
    }
    if (then.rule === 'in' && then.values === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'rule "in" needs "values"' });
    }
    if (then.rule === 'matches' && then.pattern === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'rule "matches" needs a "pattern"' });
    }
    if (then.rule === 'any_match' && then.anyMatch === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'rule "any_match" needs an "anyMatch" condition',
      });
    }
    // Supplying `anyMatch` to any other rule silently does nothing, which is a
    // trap worth failing loudly on: the author clearly meant `any_match`.
    if (then.rule !== 'any_match' && then.anyMatch !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `"anyMatch" only applies to rule "any_match"; rule "${then.rule}" would ignore it`,
      });
    }
  });

export const conditionalRuleSchema = z
  .object({
    id: z.string().min(1),
    description: z.string().optional(),
    if: pathPredicateSchema,
    then: thenClauseSchema,
    severity: z.enum(['error', 'warning']).optional(),
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Recursive node schemas
 * ------------------------------------------------------------------ */

export interface RawSegmentNode {
  kind: 'segment';
  segment: string;
  minOccurs?: number;
  maxOccurs?: number;
  jsonPath?: string;
  description?: string;
  elements?: z.infer<typeof elementSchema>[];
}

export interface RawLoopNode {
  kind: 'loop';
  loop: string;
  triggerSegment: string;
  minOccurs?: number;
  maxOccurs?: number;
  jsonPath: string;
  description?: string;
  segments: RawNode[];
}

export type RawNode = RawSegmentNode | RawLoopNode;

/**
 * YAML nodes have no explicit discriminator — a node is a loop when it has a
 * `loop:` key. Synthesising one before validation turns what would otherwise be
 * an unreadable union error into a precise message about the actual node, and
 * it happens to produce exactly the `kind` field the domain model uses.
 */
function tagNodeKind(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const object = value as Record<string, unknown>;
  if ('kind' in object) return object;
  return { ...object, kind: 'loop' in object ? 'loop' : 'segment' };
}

const segmentNodeSchema = z
  .object({
    kind: z.literal('segment'),
    segment: identifier,
    minOccurs: occurrence.optional(),
    maxOccurs: occurrence.optional(),
    jsonPath: z.string().min(1).optional(),
    description: z.string().optional(),
    elements: z.array(elementSchema).optional(),
  })
  .strict();

// The recursion is deferred inside the array rather than around the whole
// object, so this stays a ZodObject and can take part in a discriminated union.
const loopNodeSchema = z
  .object({
    kind: z.literal('loop'),
    loop: identifier,
    triggerSegment: identifier,
    minOccurs: occurrence.optional(),
    maxOccurs: occurrence.optional(),
    jsonPath: z.string().min(1),
    description: z.string().optional(),
    segments: z.array(z.lazy((): z.ZodType<RawNode> => nodeSchema)).min(1),
  })
  .strict();

export const nodeSchema: z.ZodType<RawNode> = z.preprocess(
  tagNodeKind,
  z.discriminatedUnion('kind', [loopNodeSchema, segmentNodeSchema]),
) as z.ZodType<RawNode>;

export const mappingSchema = z
  .object({
    transactionSet: z.string().min(1),
    version: z.string().min(1),
    name: z.string().min(1),
    functionalCode: z.string().min(1).optional(),
    description: z.string().optional(),
    root: z.array(nodeSchema).min(1),
    conditionalRules: z.array(conditionalRuleSchema).optional(),
  })
  .strict();

export type RawMapping = z.infer<typeof mappingSchema>;

/* ------------------------------------------------------------------ *
 * Overlays
 * ------------------------------------------------------------------ */

const overlayElementSchema = z
  .object({
    position: z.number().int().positive(),
    component: z.number().int().positive().optional(),
    required: z.boolean().optional(),
    type: elementType.optional(),
    format: z.string().optional(),
    codes: z.array(z.string()).nonempty().optional(),
    codesRef: z.string().min(1).optional(),
    minLength: z.number().int().nonnegative().optional(),
    maxLength: z.number().int().positive().optional(),
  })
  .strict();

export interface RawOverlaySegmentNode {
  kind: 'segment';
  segment: string;
  minOccurs?: number;
  maxOccurs?: number;
  elements?: z.infer<typeof overlayElementSchema>[];
}

export interface RawOverlayLoopNode {
  kind: 'loop';
  loop: string;
  minOccurs?: number;
  maxOccurs?: number;
  segments?: RawOverlayNode[];
}

export type RawOverlayNode = RawOverlaySegmentNode | RawOverlayLoopNode;

const overlaySegmentNodeSchema = z
  .object({
    kind: z.literal('segment'),
    segment: identifier,
    minOccurs: occurrence.optional(),
    maxOccurs: occurrence.optional(),
    elements: z.array(overlayElementSchema).optional(),
  })
  .strict();

const overlayLoopNodeSchema = z
  .object({
    kind: z.literal('loop'),
    loop: identifier,
    minOccurs: occurrence.optional(),
    maxOccurs: occurrence.optional(),
    segments: z.array(z.lazy((): z.ZodType<RawOverlayNode> => overlayNodeSchema)).optional(),
  })
  .strict();

export const overlayNodeSchema: z.ZodType<RawOverlayNode> = z.preprocess(
  tagNodeKind,
  z.discriminatedUnion('kind', [overlayLoopNodeSchema, overlaySegmentNodeSchema]),
) as z.ZodType<RawOverlayNode>;

export const overlaySchema = z
  .object({
    partner: z.string().min(1),
    transactionSet: z.string().min(1),
    version: z.string().min(1).optional(),
    description: z.string().optional(),
    root: z.array(overlayNodeSchema).optional(),
    conditionalRules: z.array(conditionalRuleSchema).optional(),
  })
  .strict();

export type RawOverlay = z.infer<typeof overlaySchema>;

/* ------------------------------------------------------------------ *
 * Code lists
 * ------------------------------------------------------------------ */

export const codeListSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    description: z.string().optional(),
    codes: z
      .array(
        z.union([
          z.string(),
          z
            .object({ code: z.string().min(1), description: z.string().optional() })
            .strict(),
        ]),
      )
      .min(1),
  })
  .strict();

export type RawCodeList = z.infer<typeof codeListSchema>;

/** A code list file may hold one list or a `codeLists:` array of them. */
export const codeListFileSchema = z.union([
  codeListSchema,
  z.object({ codeLists: z.array(codeListSchema).min(1) }).strict(),
]);

/** Formats a zod error into something a mapping author can act on. */
export function describeSchemaError(error: z.ZodError, file: string): string {
  const issues = error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `  - ${path}: ${issue.message}`;
    })
    .join('\n');
  return `${file} does not match the expected schema:\n${issues}`;
}
