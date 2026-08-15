/**
 * Use case: AST or already-projected JSON + mapping -> validation errors.
 *
 * Accepting either input is deliberate. Validating an AST is the normal
 * inbound path; validating plain JSON lets a caller check a document they are
 * about to *send*, before any EDI exists.
 */

import type { DocumentAST } from '../../domain/entities/ast';
import type { ResolvedMapping } from '../../domain/entities/mapping';
import type { ValidationError } from '../../domain/errors/validation-error';
import { project, type JsonObject, type ProjectOptions } from '../../domain/services/projector';
import { validate, type ValidateOptions } from '../../domain/services/validator';

export interface ValidateDocumentRequest {
  /** Supply exactly one of `ast` or `json`. */
  readonly ast?: DocumentAST;
  readonly json?: JsonObject;
  readonly mapping: ResolvedMapping;
  readonly projectOptions?: ProjectOptions;
  readonly validateOptions?: ValidateOptions;
}

export interface ValidateDocumentResult {
  readonly json: JsonObject;
  readonly errors: readonly ValidationError[];
  /** Errors only, excluding entries a mapping marked as warnings. */
  readonly errorCount: number;
  readonly warningCount: number;
  readonly valid: boolean;
}

export class ValidateDocumentUseCase {
  execute(request: ValidateDocumentRequest): ValidateDocumentResult {
    const json = request.json ?? (request.ast ? project(request.ast, request.projectOptions) : {});
    const errors = validate(json, request.mapping, request.validateOptions);
    const errorCount = errors.filter((e) => e.severity === 'error').length;

    return {
      json,
      errors,
      errorCount,
      warningCount: errors.length - errorCount,
      valid: errorCount === 0,
    };
  }
}
