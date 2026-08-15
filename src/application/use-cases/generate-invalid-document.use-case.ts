/**
 * Use case: mapping + a list of defects -> a deliberately broken EDI document.
 *
 * This exists to test the tester. A validator that has only ever seen valid
 * documents is unproven; generating known-bad documents and asserting the
 * engine reports exactly those problems is what makes the guarantees real.
 */

import type { ResolvedMapping } from '../../domain/entities/mapping';
import {
  generateInvalid,
  type DefectKind,
  type GenerateOptions,
  type InjectedDefect,
} from '../../domain/services/generator';
import {
  serializeDocument,
  serializeSegments,
  type EnvelopeOptions,
  type OutboundSegment,
  type SerializeOptions,
} from '../../domain/services/serializer';

/** Every defect kind, for callers that just want "something broken". */
export const ALL_DEFECT_KINDS: readonly DefectKind[] = [
  'missing_required_element',
  'invalid_code',
  'invalid_type',
  'invalid_format',
  'too_long',
  'missing_required_segment',
  'too_many_occurrences',
  'unexpected_segment',
  'out_of_order_segment',
];

export interface GenerateInvalidDocumentRequest {
  readonly mapping: ResolvedMapping;
  /** Defects to inject; defaults to a representative content-level set. */
  readonly defects?: readonly DefectKind[];
  readonly generate?: GenerateOptions;
  readonly envelope?: EnvelopeOptions;
  readonly serialize?: SerializeOptions;
  readonly withoutEnvelope?: boolean;
}

export interface GenerateInvalidDocumentResult {
  readonly text: string;
  readonly segments: readonly OutboundSegment[];
  /** What was actually injected — a defect with nowhere to land is skipped. */
  readonly defects: readonly InjectedDefect[];
  readonly transactionSet: string;
}

const DEFAULT_DEFECTS: readonly DefectKind[] = [
  'missing_required_element',
  'invalid_code',
  'invalid_type',
];

export class GenerateInvalidDocumentUseCase {
  execute(request: GenerateInvalidDocumentRequest): GenerateInvalidDocumentResult {
    const { mapping } = request;
    const { segments, defects } = generateInvalid(
      mapping,
      request.defects ?? DEFAULT_DEFECTS,
      request.generate,
    );

    const envelope: EnvelopeOptions = {
      version: mapping.version,
      ...(mapping.functionalCode ? { functionalCode: mapping.functionalCode } : {}),
      ...request.envelope,
    };

    const text = request.withoutEnvelope
      ? serializeSegments(segments, request.serialize)
      : serializeDocument(segments, mapping.transactionSet, envelope, request.serialize ?? {});

    return { text, segments, defects, transactionSet: mapping.transactionSet };
  }
}
