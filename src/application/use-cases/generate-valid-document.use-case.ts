/**
 * Use case: mapping -> a conforming EDI document.
 *
 * Useful for partner onboarding ("here is what we will send you") and as the
 * strongest single test of the engine: generate from a mapping, parse it back,
 * project it, validate it, and expect zero errors.
 */

import type { ResolvedMapping } from '../../domain/entities/mapping';
import { generateValid, type GenerateOptions } from '../../domain/services/generator';
import {
  serializeDocument,
  serializeSegments,
  type EnvelopeOptions,
  type OutboundSegment,
  type SerializeOptions,
} from '../../domain/services/serializer';

export interface GenerateValidDocumentRequest {
  readonly mapping: ResolvedMapping;
  readonly generate?: GenerateOptions;
  readonly envelope?: EnvelopeOptions;
  readonly serialize?: SerializeOptions;
  /** Emit only the transaction body, without the interchange wrapper. */
  readonly withoutEnvelope?: boolean;
}

export interface GenerateValidDocumentResult {
  readonly text: string;
  readonly segments: readonly OutboundSegment[];
  readonly transactionSet: string;
}

export class GenerateValidDocumentUseCase {
  execute(request: GenerateValidDocumentRequest): GenerateValidDocumentResult {
    const { mapping } = request;
    const segments = generateValid(mapping, request.generate);

    const envelope: EnvelopeOptions = {
      version: mapping.version,
      ...(mapping.functionalCode ? { functionalCode: mapping.functionalCode } : {}),
      ...request.envelope,
    };

    const text = request.withoutEnvelope
      ? serializeSegments(segments, request.serialize)
      : serializeDocument(segments, mapping.transactionSet, envelope, request.serialize ?? {});

    return { text, segments, transactionSet: mapping.transactionSet };
  }
}
