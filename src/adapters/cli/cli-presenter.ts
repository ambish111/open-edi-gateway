/**
 * Formats use-case results for a terminal.
 *
 * Presentation only: this file decides how a result *looks*, never what it
 * means. It returns strings rather than writing to stdout so it stays testable
 * without capturing process output.
 */

import type { ParseError } from '../../domain/errors/parse-error';
import type { ValidationError } from '../../domain/errors/validation-error';
import type { ResolvedMapping } from '../../domain/entities/mapping';
import type { JsonObject } from '../../domain/services/projector';
import type { InjectedDefect } from '../../domain/services/generator';

export type OutputFormat = 'text' | 'json';

export interface PresentOptions {
  readonly format?: OutputFormat;
  /** Disable ANSI colour, e.g. when stdout is not a terminal. */
  readonly color?: boolean;
}

const COLORS = {
  reset: '[0m',
  bold: '[1m',
  dim: '[2m',
  red: '[31m',
  green: '[32m',
  yellow: '[33m',
  cyan: '[36m',
};

export class CliPresenter {
  private readonly useColor: boolean;

  constructor(options: PresentOptions = {}) {
    this.useColor = options.color ?? false;
  }

  private paint(text: string, color: keyof typeof COLORS): string {
    return this.useColor ? `${COLORS[color]}${text}${COLORS.reset}` : text;
  }

  /** Renders a parse + validate run. */
  presentReport(report: {
    readonly mapping: ResolvedMapping;
    readonly source?: string;
    readonly documents: readonly {
      readonly controlNumber: string;
      readonly structuralErrors: readonly ParseError[];
      readonly validationErrors: readonly ValidationError[];
    }[];
    readonly structuralErrors: readonly ParseError[];
    readonly validationErrors: readonly ValidationError[];
    readonly valid: boolean;
  }): string {
    const lines: string[] = [];
    const label = `${report.mapping.transactionSet} (${report.mapping.name})`;
    const partner = report.mapping.partner ? ` · partner ${report.mapping.partner}` : '';

    lines.push(
      this.paint(`${report.source ?? 'input'} — ${label}${partner}`, 'bold'),
    );
    lines.push(
      this.paint(
        `${report.documents.length} transaction set${report.documents.length === 1 ? '' : 's'}`,
        'dim',
      ),
    );
    lines.push('');

    for (const error of report.structuralErrors) {
      lines.push(this.formatParseError(error));
    }
    for (const error of report.validationErrors) {
      lines.push(this.formatValidationError(error));
    }

    const errorCount =
      report.structuralErrors.length +
      report.validationErrors.filter((e) => e.severity === 'error').length;
    const warningCount = report.validationErrors.filter((e) => e.severity === 'warning').length;

    if (errorCount === 0 && warningCount === 0) {
      lines.push(this.paint('✔ No problems found.', 'green'));
    } else {
      lines.push('');
      const summary = [
        errorCount > 0 ? `${errorCount} error${errorCount === 1 ? '' : 's'}` : null,
        warningCount > 0 ? `${warningCount} warning${warningCount === 1 ? '' : 's'}` : null,
      ]
        .filter(Boolean)
        .join(', ');
      lines.push(this.paint(`✖ ${summary}.`, errorCount > 0 ? 'red' : 'yellow'));
    }

    return lines.join('\n');
  }

  formatParseError(error: ParseError): string {
    const where = [
      error.line !== undefined ? `line ${error.line}` : null,
      error.segmentTag ? `segment ${error.segmentTag}` : null,
      error.defPath ? `at ${error.defPath}` : null,
    ]
      .filter(Boolean)
      .join(', ');

    const detail =
      error.expected !== undefined || error.actual !== undefined
        ? this.paint(` (expected ${error.expected ?? '—'}, found ${error.actual ?? '—'})`, 'dim')
        : '';

    return `${this.paint('structure', 'red')} ${this.paint(error.rule, 'cyan')} ${where ? `${where}: ` : ''}${error.message}${detail}`;
  }

  formatValidationError(error: ValidationError): string {
    const severity = error.severity === 'warning' ? 'warning' : 'content';
    const tone = error.severity === 'warning' ? 'yellow' : 'red';
    const origin = error.segmentTag
      ? this.paint(
          ` [${error.segmentTag}${error.elementPosition ? `${String(error.elementPosition).padStart(2, '0')}` : ''}]`,
          'dim',
        )
      : '';
    const ruleId = error.ruleId ? this.paint(` {${error.ruleId}}`, 'dim') : '';

    return `${this.paint(severity, tone)} ${this.paint(error.rule, 'cyan')} ${error.path}: ${error.message}${origin}${ruleId}`;
  }

  /** Renders projected JSON. */
  presentJson(value: unknown): string {
    return JSON.stringify(value, null, 2);
  }

  /** Renders a mapping summary for `mappings` / `describe`. */
  presentMapping(mapping: ResolvedMapping): string {
    const lines: string[] = [];
    lines.push(this.paint(`${mapping.transactionSet} — ${mapping.name}`, 'bold'));
    lines.push(this.paint(`version ${mapping.version}`, 'dim'));
    if (mapping.partner) lines.push(this.paint(`partner overlay: ${mapping.partner}`, 'dim'));
    lines.push('');
    lines.push(...describeNodes(mapping.root, 0));

    const rules = mapping.conditionalRules ?? [];
    if (rules.length > 0) {
      lines.push('');
      lines.push(this.paint('Conditional rules', 'bold'));
      for (const rule of rules) {
        const severity = rule.severity === 'warning' ? ' (warning)' : '';
        lines.push(`  ${rule.id}${severity}: ${rule.description ?? rule.then.condition ?? ''}`);
      }
    }

    lines.push('');
    lines.push(this.paint(`${mapping.codeLists.size} code lists loaded`, 'dim'));
    return lines.join('\n');
  }

  presentDefects(defects: readonly InjectedDefect[]): string {
    if (defects.length === 0) return this.paint('No defects could be injected.', 'yellow');
    return defects
      .map((defect) => `${this.paint(defect.kind, 'cyan')} ${defect.at}: ${defect.description}`)
      .join('\n');
  }

  presentError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return this.paint(`error: ${message}`, 'red');
  }

  presentProjection(json: JsonObject): string {
    return this.presentJson(json);
  }
}

/** Renders the mapping tree as an indented outline. */
function describeNodes(
  nodes: readonly ResolvedMapping['root'][number][],
  depth: number,
): string[] {
  const lines: string[] = [];
  const indent = '  '.repeat(depth + 1);

  for (const node of nodes) {
    const occurs = `${node.minOccurs}..${node.maxOccurs >= 100_000 ? '∞' : node.maxOccurs}`;
    if (node.kind === 'segment') {
      const path = node.jsonPath ? ` -> ${node.jsonPath}` : '';
      lines.push(`${indent}${node.segment} [${occurs}]${path}`);
      for (const element of node.elements) {
        const bits = [
          element.type,
          element.required ? 'required' : null,
          element.codesRef ? `codes:${element.codesRef}` : null,
          element.codes ? `codes:[${element.codes.join(',')}]` : null,
          element.format,
        ].filter(Boolean);
        lines.push(
          `${indent}  ${String(element.position).padStart(2, '0')} ${element.field}${bits.length > 0 ? ` (${bits.join(', ')})` : ''}`,
        );
      }
    } else {
      lines.push(`${indent}${node.loop} [${occurs}] trigger ${node.triggerSegment} -> ${node.jsonPath}`);
      lines.push(...describeNodes(node.segments, depth + 1));
    }
  }
  return lines;
}
