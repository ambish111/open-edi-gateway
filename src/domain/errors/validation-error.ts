/**
 * Content problems found while validating the projected JSON against a mapping.
 *
 * Like ParseError, a ValidationError is returned rather than thrown: validation
 * always reports every problem it can find, not just the first.
 */

import type { RuleSeverity } from '../entities/mapping';

export type ValidationErrorRule =
  /** A required element had no value. */
  | 'required'
  /** The value did not match the element's declared type. */
  | 'type'
  /** The value did not match the element's declared format. */
  | 'format'
  /** The value was not in the element's code list. */
  | 'code_list'
  /** The value violated minLength/maxLength. */
  | 'length'
  /** A `conditionalRules` entry was not satisfied. */
  | 'conditional';

export interface ValidationError {
  readonly rule: ValidationErrorRule;
  /** JSON path into the projected document, with concrete array indices. */
  readonly path: string;
  readonly message: string;
  readonly severity: RuleSeverity;
  /** Conditional rule id, when `rule` is `conditional`. */
  readonly ruleId?: string;
  /** Segment tag the value came from, when known. */
  readonly segmentTag?: string;
  /** 1-based element position within that segment, when known. */
  readonly elementPosition?: number;
  readonly expected?: string;
  readonly actual?: string;
}

/** Builds a ValidationError, dropping keys whose value is undefined. */
export function createValidationError(
  rule: ValidationErrorRule,
  path: string,
  message: string,
  details: Omit<ValidationError, 'rule' | 'path' | 'message' | 'severity'> & {
    severity?: RuleSeverity;
  } = {},
): ValidationError {
  const { severity = 'error', ...rest } = details;
  const error: Record<string, unknown> = { rule, path, message, severity };
  for (const [key, value] of Object.entries(rest)) {
    if (value !== undefined) error[key] = value;
  }
  return error as unknown as ValidationError;
}
