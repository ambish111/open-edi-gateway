/**
 * AST + mapping -> plain JSON.
 *
 * Projection is driven entirely by `jsonPath` on the mapping nodes and `field`
 * on the element definitions. The projector has no idea what any of the fields
 * mean; it only knows how to place values.
 *
 * Path grammar:
 *   `header`               object at the root
 *   `header.parties[]`     append an object to an array, nested under `header`
 *   `line_items[]`         append an object to a root-level array
 *   omitted                merge fields into the enclosing object
 */

import type { ASTNode, DocumentAST, RawSegment } from '../entities/ast';
import type { ElementDef, ElementType } from '../entities/mapping';

/** A projected document: nested plain objects, arrays and scalars. */
export type JsonValue = string | number | boolean | null | JsonObject | JsonArray;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type JsonArray = JsonValue[];

export interface ProjectOptions {
  /**
   * Keep elements whose value is the empty string. Off by default: absent and
   * empty mean the same thing in X12, and omitting them keeps output readable.
   */
  readonly includeEmpty?: boolean;
  /**
   * Convert `number`/`integer` typed elements to JS numbers. On by default;
   * turn it off to keep every value a string (useful when a document must
   * survive a round trip byte-for-byte).
   */
  readonly coerceTypes?: boolean;
}

/** Splits `a.b[]` into its steps: `['a', 'b']` plus an "is array" flag. */
interface ParsedPath {
  readonly steps: readonly string[];
  readonly isArray: boolean;
}

function parsePath(path: string): ParsedPath {
  const isArray = path.endsWith('[]');
  const bare = isArray ? path.slice(0, -2) : path;
  return { steps: bare.split('.').filter((s) => s.length > 0), isArray };
}

/** Walks/creates plain objects down `steps`, returning the deepest one. */
function descend(root: JsonObject, steps: readonly string[]): JsonObject {
  let current = root;
  for (const step of steps) {
    const existing = current[step];
    if (existing === undefined || existing === null || typeof existing !== 'object') {
      const created: JsonObject = {};
      current[step] = created;
      current = created;
    } else if (Array.isArray(existing)) {
      // A step that is already an array: keep appending into its last element,
      // which is what a nested `a[].b` style path means.
      const last = existing[existing.length - 1];
      if (last && typeof last === 'object' && !Array.isArray(last)) {
        current = last;
      } else {
        const created: JsonObject = {};
        existing.push(created);
        current = created;
      }
    } else {
      current = existing as JsonObject;
    }
  }
  return current;
}

/**
 * Resolves a node's target container.
 *
 * For `foo.bar[]` this appends a fresh object to `foo.bar` and returns it; for
 * `foo.bar` it returns (creating if needed) that object; for an omitted path it
 * returns the parent unchanged.
 */
function containerFor(parent: JsonObject, path: string | undefined): JsonObject {
  if (!path) return parent;
  const { steps, isArray } = parsePath(path);
  if (steps.length === 0) return parent;

  if (!isArray) return descend(parent, steps);

  const holder = descend(parent, steps.slice(0, -1));
  const key = steps[steps.length - 1]!;
  const existing = holder[key];
  const array: JsonArray = Array.isArray(existing) ? existing : [];
  if (!Array.isArray(existing)) holder[key] = array;
  const entry: JsonObject = {};
  array.push(entry);
  return entry;
}

/** Reads the raw string an element definition addresses within a segment. */
export function readElement(segment: RawSegment, def: ElementDef): string {
  const element = segment.elements[def.position - 1];
  if (!element) return '';
  if (def.component === undefined) return element.value;
  if (!element.components) return def.component === 1 ? element.value : '';
  return element.components[def.component - 1] ?? '';
}

/** Applies `type` coercion; leaves the string in place when it does not fit. */
function coerce(value: string, type: ElementType | undefined): JsonValue {
  if (type !== 'number' && type !== 'integer') return value;
  const numeric = Number(value);
  if (value.trim() === '' || Number.isNaN(numeric)) return value;
  if (type === 'integer' && !Number.isInteger(numeric)) return value;
  return numeric;
}

function projectSegment(
  segment: RawSegment,
  elements: readonly ElementDef[],
  target: JsonObject,
  options: Required<ProjectOptions>,
): void {
  for (const def of elements) {
    const raw = readElement(segment, def);
    if (raw === '' && !options.includeEmpty) continue;
    target[def.field] = options.coerceTypes ? coerce(raw, def.type) : raw;
  }
}

function projectNodes(
  nodes: readonly ASTNode[],
  parent: JsonObject,
  options: Required<ProjectOptions>,
): void {
  for (const node of nodes) {
    if (node.kind === 'segment') {
      const target = containerFor(parent, node.def.jsonPath);
      projectSegment(node.segment, node.def.elements, target, options);
    } else {
      const target = containerFor(parent, node.def.jsonPath);
      projectNodes(node.children, target, options);
    }
  }
}

/** Projects an AST into the JSON document described by the mapping's paths. */
export function project(ast: DocumentAST, options: ProjectOptions = {}): JsonObject {
  const resolved: Required<ProjectOptions> = {
    includeEmpty: options.includeEmpty ?? false,
    coerceTypes: options.coerceTypes ?? true,
  };
  const document: JsonObject = {};
  projectNodes(ast.children, document, resolved);
  return document;
}
