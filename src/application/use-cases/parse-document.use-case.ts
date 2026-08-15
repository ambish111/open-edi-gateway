/**
 * Use case: raw EDI text + mapping -> AST(s) + structural errors.
 *
 * Never throws on bad input. A document that cannot be understood at all still
 * comes back as a result with errors attached, because callers integrating with
 * trading partners need the diagnostics far more than they need an exception.
 */

import type { DocumentAST, EnvelopeNode, TransactionSetNode } from '../../domain/entities/ast';
import type { MappingDef } from '../../domain/entities/mapping';
import { createParseError, type ParseError } from '../../domain/errors/parse-error';
import { buildASTFromTransactionSet } from '../../domain/services/ast-builder';
import { parseEnvelope, type EnvelopeSpec } from '../../domain/services/envelope-parser';

export interface ParsedTransactionSet {
  readonly ast: DocumentAST;
  readonly source: TransactionSetNode;
  readonly structuralErrors: readonly ParseError[];
}

export interface ParseDocumentRequest {
  readonly text: string;
  readonly mapping: MappingDef;
  /** Override the envelope convention; defaults to standard X12. */
  readonly envelopeSpec?: EnvelopeSpec;
  /**
   * Skip transaction sets whose code differs from the mapping's. On by default:
   * one interchange may legitimately carry several transaction types.
   */
  readonly skipOtherTransactionSets?: boolean;
}

export interface ParseDocumentResult {
  readonly envelope: EnvelopeNode;
  readonly transactionSets: readonly ParsedTransactionSet[];
  /** Envelope-level and tokenizer-level errors, not tied to one transaction. */
  readonly envelopeErrors: readonly ParseError[];
  /** Every error from every level, flattened, in document order. */
  readonly structuralErrors: readonly ParseError[];
}

export class ParseDocumentUseCase {
  execute(request: ParseDocumentRequest): ParseDocumentResult {
    const skipOthers = request.skipOtherTransactionSets ?? true;
    const { envelope, errors: envelopeErrors } = parseEnvelope(
      request.text,
      request.envelopeSpec,
    );

    const transactionSets: ParsedTransactionSet[] = [];
    const collected: ParseError[] = [...envelopeErrors];

    for (const interchange of envelope.interchanges) {
      for (const group of interchange.groups) {
        for (const source of group.transactionSets) {
          const matches = source.code === request.mapping.transactionSet;
          if (!matches && skipOthers) continue;

          const errors: ParseError[] = [];
          if (!matches) {
            errors.push(
              createParseError(
                'envelope',
                `Transaction set is "${source.code}" but the mapping describes "${request.mapping.transactionSet}".`,
                {
                  segmentTag: source.header.tag,
                  segmentIndex: source.header.index,
                  line: source.header.line,
                  expected: request.mapping.transactionSet,
                  actual: source.code,
                },
              ),
            );
          }

          const built = buildASTFromTransactionSet(source, request.mapping);
          errors.push(...built.errors);
          transactionSets.push({ ast: built.ast, source, structuralErrors: errors });
          collected.push(...errors);
        }
      }
    }

    if (transactionSets.length === 0 && envelopeErrors.length === 0) {
      collected.push(
        createParseError(
          'envelope',
          `No transaction set matching "${request.mapping.transactionSet}" was found in the document.`,
          { expected: request.mapping.transactionSet },
        ),
      );
    }

    return {
      envelope,
      transactionSets,
      envelopeErrors,
      structuralErrors: collected,
    };
  }
}
