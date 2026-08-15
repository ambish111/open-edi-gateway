/** Use case: AST + mapping -> JSON. A thin orchestration of the projector. */

import type { DocumentAST } from '../../domain/entities/ast';
import { project, type JsonObject, type ProjectOptions } from '../../domain/services/projector';

export interface ProjectDocumentRequest {
  readonly ast: DocumentAST;
  readonly options?: ProjectOptions;
}

export interface ProjectDocumentResult {
  readonly json: JsonObject;
  readonly transactionSet: string;
  readonly controlNumber: string;
}

export class ProjectDocumentUseCase {
  execute(request: ProjectDocumentRequest): ProjectDocumentResult {
    return {
      json: project(request.ast, request.options),
      transactionSet: request.ast.transactionSet,
      controlNumber: request.ast.controlNumber,
    };
  }
}
