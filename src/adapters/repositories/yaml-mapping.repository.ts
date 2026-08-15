/**
 * MappingRepositoryPort backed by YAML files on disk.
 *
 * Layout:
 *   <root>/<version>/<transactionSet>.yaml            base mapping
 *   <root>/<version>/partners/<PARTNER>/<set>.yaml    partner overlay
 *
 * This adapter is the translation point: raw YAML in, validated by zod, out as
 * the plain `MappingDef` / `OverlayDef` the domain defines. Defaults that the
 * YAML leaves implicit (minOccurs 0, maxOccurs 1) are applied here so the
 * domain always receives a fully specified mapping.
 */

import { join } from 'node:path';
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
  SegmentDef,
} from '../../domain/entities/mapping';
import { MappingError } from '../../domain/errors/mapping-error';
import type {
  MappingId,
  MappingRepositoryPort,
} from '../../application/ports/mapping-repository.port';
import {
  describeSchemaError,
  mappingSchema,
  overlaySchema,
  type RawMapping,
  type RawNode,
  type RawOverlay,
  type RawOverlayNode,
} from '../../infrastructure/schema/mapping.schema';
import {
  YamlReadError,
  type YamlFileReader,
} from '../../infrastructure/yaml/yaml-file-reader';

export interface YamlMappingRepositoryOptions {
  /** Directory holding one subdirectory per standard version. */
  readonly directory: string;
  /** Version used when a caller does not name one. */
  readonly defaultVersion?: string;
  /** Subdirectory name holding partner overlays within a version. */
  readonly partnersDirectory?: string;
}

export class YamlMappingRepository implements MappingRepositoryPort {
  private readonly reader: YamlFileReader;
  private readonly directory: string;
  private readonly defaultVersion: string | undefined;
  private readonly partnersDirectory: string;

  constructor(reader: YamlFileReader, options: YamlMappingRepositoryOptions) {
    this.reader = reader;
    this.directory = options.directory;
    this.defaultVersion = options.defaultVersion;
    this.partnersDirectory = options.partnersDirectory ?? 'partners';
  }

  async loadMapping(id: MappingId): Promise<MappingDef> {
    const version = this.versionFor(id);
    const file = join(this.directory, version, `${id.transactionSet}.yaml`);

    if (!this.reader.exists(file)) {
      throw new MappingError(
        'mapping_not_found',
        `No mapping for transaction set "${id.transactionSet}" version "${version}".`,
        file,
      );
    }

    const raw = this.parse(file, mappingSchema, 'mapping');
    const mapping = toMapping(raw);

    if (mapping.transactionSet !== id.transactionSet) {
      throw new MappingError(
        'mapping_identity_mismatch',
        `Mapping file declares transaction set "${mapping.transactionSet}" but is filed under "${id.transactionSet}".`,
        file,
      );
    }
    return mapping;
  }

  async loadOverlay(id: MappingId, partner: string): Promise<OverlayDef | null> {
    const version = this.versionFor(id);
    const file = join(
      this.directory,
      version,
      this.partnersDirectory,
      partner,
      `${id.transactionSet}.yaml`,
    );
    if (!this.reader.exists(file)) return null;

    const raw = this.parse(file, overlaySchema, 'overlay');
    return toOverlay(raw);
  }

  async listMappings(): Promise<MappingId[]> {
    if (!this.reader.exists(this.directory)) return [];
    const versions = this.defaultVersion ? [this.defaultVersion] : [];
    const found: MappingId[] = [];

    for (const version of versions) {
      const directory = join(this.directory, version);
      if (!this.reader.exists(directory)) continue;
      for (const file of this.reader.listYamlFiles(directory)) {
        const name = file.split(/[\\/]/).pop() ?? '';
        found.push({ transactionSet: name.replace(/\.ya?ml$/i, ''), version });
      }
    }
    return found;
  }

  private versionFor(id: MappingId): string {
    const version = id.version ?? this.defaultVersion;
    if (!version) {
      throw new MappingError(
        'mapping_version_required',
        `No version given for transaction set "${id.transactionSet}" and no default version is configured.`,
      );
    }
    return version;
  }

  private parse<T>(
    file: string,
    schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: import('zod').ZodError } },
    kind: 'mapping' | 'overlay',
  ): T {
    let contents: unknown;
    try {
      contents = this.reader.readYaml(file);
    } catch (error) {
      if (error instanceof YamlReadError) {
        throw new MappingError(`${kind}_unreadable`, error.message, file);
      }
      throw error;
    }

    const parsed = schema.safeParse(contents);
    if (!parsed.success) {
      throw new MappingError(`${kind}_invalid`, describeSchemaError(parsed.error, file), file);
    }
    return parsed.data;
  }
}

/* ------------------------------------------------------------------ *
 * YAML shape -> domain shape
 * ------------------------------------------------------------------ */

/** X12's own defaults: a slot is optional and singular unless stated otherwise. */
const DEFAULT_MIN_OCCURS = 0;
const DEFAULT_MAX_OCCURS = 1;

export function toMapping(raw: RawMapping): MappingDef {
  const mapping: MappingDef = {
    transactionSet: raw.transactionSet,
    version: raw.version,
    name: raw.name,
    ...(raw.functionalCode ? { functionalCode: raw.functionalCode } : {}),
    root: raw.root.map(toNode),
    ...(raw.conditionalRules
      ? { conditionalRules: raw.conditionalRules as ConditionalRule[] }
      : {}),
  };
  assertUniqueLoopIds(mapping.root, new Set<string>());
  return mapping;
}

function toNode(raw: RawNode): MappingNodeDef {
  return raw.kind === 'loop' ? toLoop(raw) : toSegment(raw);
}

function toSegment(raw: Extract<RawNode, { kind: 'segment' }>): SegmentDef {
  return {
    kind: 'segment',
    segment: raw.segment,
    minOccurs: raw.minOccurs ?? DEFAULT_MIN_OCCURS,
    maxOccurs: raw.maxOccurs ?? DEFAULT_MAX_OCCURS,
    ...(raw.jsonPath ? { jsonPath: raw.jsonPath } : {}),
    ...(raw.description ? { description: raw.description } : {}),
    elements: (raw.elements ?? []).map(toElement),
  };
}

function toLoop(raw: Extract<RawNode, { kind: 'loop' }>): LoopDef {
  return {
    kind: 'loop',
    loop: raw.loop,
    triggerSegment: raw.triggerSegment,
    minOccurs: raw.minOccurs ?? DEFAULT_MIN_OCCURS,
    maxOccurs: raw.maxOccurs ?? DEFAULT_MAX_OCCURS,
    jsonPath: raw.jsonPath,
    ...(raw.description ? { description: raw.description } : {}),
    segments: raw.segments.map(toNode),
  };
}

function toElement(raw: RawMappingElement): ElementDef {
  const element: Record<string, unknown> = { position: raw.position, field: raw.field };
  for (const key of [
    'component',
    'type',
    'format',
    'required',
    'codesRef',
    'codes',
    'minLength',
    'maxLength',
    'example',
    'description',
  ] as const) {
    const value = raw[key];
    if (value !== undefined) element[key] = value;
  }
  return element as unknown as ElementDef;
}

type RawMappingElement = NonNullable<Extract<RawNode, { kind: 'segment' }>['elements']>[number];

function assertUniqueLoopIds(nodes: readonly MappingNodeDef[], seen: Set<string>): void {
  for (const node of nodes) {
    if (node.kind !== 'loop') continue;
    if (seen.has(node.loop)) {
      throw new MappingError(
        'duplicate_loop_id',
        `Loop id "${node.loop}" is used more than once; loop ids must be unique within a mapping.`,
      );
    }
    seen.add(node.loop);
    assertUniqueLoopIds(node.segments, seen);
  }
}

export function toOverlay(raw: RawOverlay): OverlayDef {
  return {
    partner: raw.partner,
    transactionSet: raw.transactionSet,
    ...(raw.version ? { version: raw.version } : {}),
    ...(raw.root ? { root: raw.root.map(toOverlayNode) } : {}),
    ...(raw.conditionalRules
      ? { conditionalRules: raw.conditionalRules as ConditionalRule[] }
      : {}),
  };
}

function toOverlayNode(raw: RawOverlayNode): OverlayNodeDef {
  if (raw.kind === 'loop') {
    const loop: OverlayLoopDef = {
      kind: 'loop',
      loop: raw.loop,
      ...(raw.minOccurs !== undefined ? { minOccurs: raw.minOccurs } : {}),
      ...(raw.maxOccurs !== undefined ? { maxOccurs: raw.maxOccurs } : {}),
      ...(raw.segments ? { segments: raw.segments.map(toOverlayNode) } : {}),
    };
    return loop;
  }
  const segment: OverlaySegmentDef = {
    kind: 'segment',
    segment: raw.segment,
    ...(raw.minOccurs !== undefined ? { minOccurs: raw.minOccurs } : {}),
    ...(raw.maxOccurs !== undefined ? { maxOccurs: raw.maxOccurs } : {}),
    ...(raw.elements ? { elements: raw.elements.map(toOverlayElement) } : {}),
  };
  return segment;
}

function toOverlayElement(raw: RawOverlayElement): OverlayElementDef {
  const element: Record<string, unknown> = { position: raw.position };
  for (const key of [
    'component',
    'required',
    'type',
    'format',
    'codes',
    'codesRef',
    'minLength',
    'maxLength',
  ] as const) {
    const value = raw[key];
    if (value !== undefined) element[key] = value;
  }
  return element as unknown as OverlayElementDef;
}

type RawOverlayElement = NonNullable<
  Extract<RawOverlayNode, { kind: 'segment' }>['elements']
>[number];
