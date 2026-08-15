/**
 * Use case: mapping + a conditional rule id -> a document that trips that rule.
 *
 * Distinct from `generate-invalid`, which breaks a document *structurally* or
 * at the element level. This one demonstrates a business rule: it reads the
 * rule from the mapping, traces its `if` path back to the element that produces
 * it, and builds a document where the condition holds but the requirement does
 * not.
 *
 * Useful for showing a trading partner exactly what a rule rejects, and for
 * checking that a rule you just wrote actually fires.
 */

import type { ResolvedMapping } from '../../domain/entities/mapping';
import { generateRuleViolation, type GenerateOptions } from '../../domain/services/generator';
import {
  serializeDocument,
  serializeSegments,
  type EnvelopeOptions,
  type OutboundSegment,
  type SerializeOptions,
} from '../../domain/services/serializer';

export interface GenerateRuleViolationRequest {
  readonly mapping: ResolvedMapping;
  /** Id of the conditional rule to violate. */
  readonly ruleId: string;
  readonly generate?: GenerateOptions;
  readonly envelope?: EnvelopeOptions;
  readonly serialize?: SerializeOptions;
  readonly withoutEnvelope?: boolean;
}

export interface GenerateRuleViolationResult {
  readonly text: string;
  readonly segments: readonly OutboundSegment[];
  /** What was changed to trip the rule. */
  readonly description: string;
  readonly ruleId: string;
}

export class GenerateRuleViolationUseCase {
  /**
   * Returns null when the rule is unknown, or when it cannot be tripped by
   * setting a single element — saying so is better than returning a document
   * that does not actually demonstrate anything.
   */
  execute(request: GenerateRuleViolationRequest): GenerateRuleViolationResult | null {
    const { mapping } = request;
    const rule = (mapping.conditionalRules ?? []).find((r) => r.id === request.ruleId);
    if (!rule) return null;

    const violation = generateRuleViolation(mapping, rule, request.generate);
    if (!violation) return null;

    const envelope: EnvelopeOptions = {
      version: mapping.version,
      ...(mapping.functionalCode ? { functionalCode: mapping.functionalCode } : {}),
      ...request.envelope,
    };

    const text = request.withoutEnvelope
      ? serializeSegments(violation.segments, request.serialize)
      : serializeDocument(
          violation.segments,
          mapping.transactionSet,
          envelope,
          request.serialize ?? {},
        );

    return {
      text,
      segments: violation.segments,
      description: violation.description,
      ruleId: rule.id,
    };
  }
}
