/**
 * Public library API.
 *
 * Programmatic callers get use cases pre-wired with the default adapters via
 * `createEngine()`, plus the domain types they need to work with the results.
 * Concrete adapters are never constructed here — that is the container's job.
 */

import { createContainer, type Container, type ContainerOptions } from './infrastructure/di/container';
import type { MappingId } from './application/ports/mapping-repository.port';
import type { ResolvedMapping } from './domain/entities/mapping';
import type { ParseError } from './domain/errors/parse-error';
import type { ValidationError } from './domain/errors/validation-error';
import type { JsonObject } from './domain/services/projector';
import type { DocumentAST } from './domain/entities/ast';

export interface EngineRequest extends MappingId {
  readonly partner?: string;
}

/** The result of taking one EDI document all the way through the pipeline. */
export interface ProcessResult {
  readonly mapping: ResolvedMapping;
  readonly documents: readonly ProcessedDocument[];
  readonly structuralErrors: readonly ParseError[];
  readonly validationErrors: readonly ValidationError[];
  readonly valid: boolean;
}

export interface ProcessedDocument {
  readonly ast: DocumentAST;
  readonly json: JsonObject;
  readonly controlNumber: string;
  readonly structuralErrors: readonly ParseError[];
  readonly validationErrors: readonly ValidationError[];
}

export interface Engine extends Container {
  /** Parse, project and validate one EDI payload in a single call. */
  process(text: string, request: EngineRequest): Promise<ProcessResult>;
  /** Generate a conforming document for a mapping. */
  generate(request: EngineRequest): Promise<string>;
}

export function createEngine(options: ContainerOptions = {}): Engine {
  const container = createContainer(options);

  return {
    ...container,

    async process(text: string, request: EngineRequest): Promise<ProcessResult> {
      const mapping = await container.loadResolvedMapping.execute(request);
      const parsed = container.parseDocument.execute({ text, mapping });

      const documents = parsed.transactionSets.map((transaction) => {
        const validated = container.validateDocument.execute({
          ast: transaction.ast,
          mapping,
        });
        return {
          ast: transaction.ast,
          json: validated.json,
          controlNumber: transaction.ast.controlNumber,
          structuralErrors: transaction.structuralErrors,
          validationErrors: validated.errors,
        };
      });

      const validationErrors = documents.flatMap((d) => d.validationErrors);
      return {
        mapping,
        documents,
        structuralErrors: parsed.structuralErrors,
        validationErrors,
        valid:
          parsed.structuralErrors.length === 0 &&
          validationErrors.every((e) => e.severity !== 'error'),
      };
    },

    async generate(request: EngineRequest): Promise<string> {
      const mapping = await container.loadResolvedMapping.execute(request);
      return container.generateValidDocument.execute({ mapping }).text;
    },
  };
}

/* Re-exported types, so consumers need not reach into the layer directories. */
export type { Container, ContainerOptions } from './infrastructure/di/container';
export type {
  CodeList,
  CodeListEntry,
} from './domain/entities/code-list';
export type {
  ConditionalRule,
  ElementDef,
  ElementType,
  LoopDef,
  MappingDef,
  MappingNodeDef,
  OverlayDef,
  ResolvedMapping,
  SegmentDef,
} from './domain/entities/mapping';
export type {
  ASTNode,
  DocumentAST,
  Delimiters,
  EnvelopeNode,
  RawSegment,
} from './domain/entities/ast';
export type { ParseError, ParseErrorRule } from './domain/errors/parse-error';
export type { ValidationError, ValidationErrorRule } from './domain/errors/validation-error';
export { MappingError } from './domain/errors/mapping-error';
export type { JsonObject, JsonValue } from './domain/services/projector';
export type { MappingId, MappingRepositoryPort } from './application/ports/mapping-repository.port';
export type { CodeListRepositoryPort } from './application/ports/code-list-repository.port';
export type { DefectKind, InjectedDefect } from './domain/services/generator';
export { ALL_DEFECT_KINDS } from './application/use-cases/generate-invalid-document.use-case';
