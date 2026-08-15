/**
 * The roadmap: transaction sets the engine does not implement yet.
 *
 * Read from a data file rather than listed in code, for the same reason
 * mappings are: "which document types exist" is configuration, not behaviour.
 * Adding one is editing YAML; implementing one is deleting the entry and adding
 * a mapping.
 *
 * A malformed or missing roadmap file is not fatal — the playground simply
 * offers nothing extra. A broken side-panel should never stop the engine.
 */

import { describeSchemaError } from '../../infrastructure/schema/mapping.schema';
import { roadmapSchema } from '../../infrastructure/schema/roadmap.schema';
import type { YamlFileReader } from '../../infrastructure/yaml/yaml-file-reader';

export interface RoadmapContact {
  readonly repositoryUrl?: string;
  readonly issuesUrl?: string;
  readonly buttonLabel?: string;
  readonly headline?: string;
  readonly message?: string;
}

export interface PlannedTransactionSet {
  readonly transactionSet: string;
  readonly name: string;
  readonly version?: string;
  readonly summary?: string;
  readonly audience?: string;
  readonly notes?: readonly string[];
}

export interface Roadmap {
  readonly contact: RoadmapContact;
  readonly planned: readonly PlannedTransactionSet[];
  /** Set when the file existed but could not be used, for diagnostics. */
  readonly problem?: string;
}

export const EMPTY_ROADMAP: Roadmap = { contact: {}, planned: [] };

export function loadRoadmap(reader: YamlFileReader, path: string): Roadmap {
  if (!reader.exists(path)) return EMPTY_ROADMAP;

  let contents: unknown;
  try {
    contents = reader.readYaml(path);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...EMPTY_ROADMAP, problem: message };
  }
  if (contents === null || contents === undefined) return EMPTY_ROADMAP;

  const parsed = roadmapSchema.safeParse(contents);
  if (!parsed.success) {
    return { ...EMPTY_ROADMAP, problem: describeSchemaError(parsed.error, path) };
  }

  return {
    contact: parsed.data.contact ?? {},
    planned: parsed.data.planned ?? [],
  };
}

/** Roadmap entries with a real mapping behind them are no longer "planned". */
export function withoutImplemented(
  roadmap: Roadmap,
  implemented: readonly string[],
): Roadmap {
  const done = new Set(implemented);
  return {
    ...roadmap,
    planned: roadmap.planned.filter((entry) => !done.has(entry.transactionSet)),
  };
}
