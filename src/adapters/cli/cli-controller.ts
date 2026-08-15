/**
 * Parses argv with commander and invokes use cases.
 *
 * The controller owns argument handling and exit codes; the presenter owns
 * formatting; the use cases own behaviour. Nothing here knows how a mapping is
 * stored — it receives a wired container.
 *
 * I/O is injected too (`stdout`, `stderr`, `readFile`), so the whole CLI can be
 * driven from a test without spawning a process or capturing global streams.
 */

import { Command } from 'commander';
import type { Container } from '../../infrastructure/di/container';
import { MappingError } from '../../domain/errors/mapping-error';
import type { DefectKind } from '../../domain/services/generator';
import { ALL_DEFECT_KINDS } from '../../application/use-cases/generate-invalid-document.use-case';
import { CliPresenter, type OutputFormat } from './cli-presenter';

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly readFile: (path: string) => string;
  readonly writeFile?: (path: string, text: string) => void;
  readonly color?: boolean;
}

export interface CliResult {
  readonly exitCode: number;
}

/** Exit codes: 0 clean, 1 the document has problems, 2 the tool could not run. */
const EXIT_OK = 0;
const EXIT_DOCUMENT_INVALID = 1;
const EXIT_FAILED = 2;

export class CliController {
  private readonly container: Container;
  private readonly io: CliIo;

  constructor(container: Container, io: CliIo) {
    this.container = container;
    this.io = io;
  }

  async run(argv: readonly string[]): Promise<CliResult> {
    let exitCode = EXIT_OK;
    const program = new Command();

    program
      .name('edi-engine')
      .description('Mapping-driven X12 EDI parsing, validation and generation')
      .version('0.1.0')
      .showHelpAfterError()
      .exitOverride()
      // Commander writes help and usage errors straight to the process streams
      // by default; route them through the injected I/O so the CLI has exactly
      // one output seam.
      .configureOutput({
        writeOut: (text) => this.io.stdout(text.replace(/\n$/, '')),
        writeErr: (text) => this.io.stderr(text.replace(/\n$/, '')),
      });

    const common = <T extends Command>(command: T): T => {
      command
        .option('-t, --transaction-set <code>', 'transaction set to apply, e.g. the code in ST01')
        .option('-m, --mapping-version <id>', 'mapping set to load from, e.g. x12-4010')
        .option('-p, --partner <id>', 'apply this partner overlay');
      return command;
    };

    common(
      program
        .command('validate')
        .description('parse and validate an EDI file')
        .argument('<file>', 'EDI file to read')
        .option('-f, --format <format>', 'text or json', 'text')
        .action(async (file: string, options: CliOptions) => {
          exitCode = await this.validate(file, options);
        }),
    );

    common(
      program
        .command('parse')
        .description('parse an EDI file and print the projected JSON')
        .argument('<file>', 'EDI file to read')
        .option('--include-empty', 'keep elements whose value is empty')
        .option('--no-coerce', 'keep every value as a string')
        .action(async (file: string, options: CliOptions) => {
          exitCode = await this.parse(file, options);
        }),
    );

    common(
      program
        .command('generate')
        .description('generate a document from a mapping')
        .option('--invalid', 'inject defects instead of generating a valid document')
        .option('--defects <kinds>', 'comma-separated defect kinds to inject')
        .option('--full', 'include every optional segment, loop and element')
        .option('--iterations <n>', 'loop iterations when --full is set', '1')
        .option('--pretty', 'write one segment per line')
        .option('-o, --out <file>', 'write to a file instead of stdout')
        .action(async (options: CliOptions) => {
          exitCode = await this.generate(options);
        }),
    );

    common(
      program
        .command('describe')
        .description('print a mapping as an outline')
        .action(async (options: CliOptions) => {
          exitCode = await this.describe(options);
        }),
    );

    program
      .command('mappings')
      .description('list the mappings this engine can load')
      .action(async () => {
        exitCode = await this.listMappings();
      });

    try {
      await program.parseAsync([...argv], { from: 'user' });
    } catch (error) {
      // commander throws for --help and --version as well as for bad usage.
      const code = (error as { code?: string }).code;
      if (code === 'commander.helpDisplayed' || code === 'commander.help') return { exitCode: EXIT_OK };
      if (code === 'commander.version') return { exitCode: EXIT_OK };
      this.io.stderr(this.presenter().presentError(error));
      return { exitCode: EXIT_FAILED };
    }

    return { exitCode };
  }

  private presenter(format: OutputFormat = 'text'): CliPresenter {
    return new CliPresenter({ format, color: this.io.color ?? false });
  }

  private async validate(file: string, options: CliOptions): Promise<number> {
    const presenter = this.presenter(options.format);
    try {
      const mapping = await this.loadMapping(options);
      const text = this.io.readFile(file);
      const parsed = this.container.parseDocument.execute({ text, mapping });

      const documents = parsed.transactionSets.map((transaction) => {
        const validated = this.container.validateDocument.execute({
          ast: transaction.ast,
          mapping,
        });
        return {
          controlNumber: transaction.ast.controlNumber,
          structuralErrors: transaction.structuralErrors,
          validationErrors: validated.errors,
        };
      });

      const validationErrors = documents.flatMap((d) => d.validationErrors);
      const hasErrors =
        parsed.structuralErrors.length > 0 ||
        validationErrors.some((e) => e.severity === 'error');

      if (options.format === 'json') {
        this.io.stdout(
          presenter.presentJson({
            file,
            transactionSet: mapping.transactionSet,
            partner: mapping.partner ?? null,
            valid: !hasErrors,
            structuralErrors: parsed.structuralErrors,
            validationErrors,
          }),
        );
      } else {
        this.io.stdout(
          presenter.presentReport({
            mapping,
            source: file,
            documents,
            structuralErrors: parsed.structuralErrors,
            validationErrors,
            valid: !hasErrors,
          }),
        );
      }

      return hasErrors ? EXIT_DOCUMENT_INVALID : EXIT_OK;
    } catch (error) {
      return this.fail(error);
    }
  }

  private async parse(file: string, options: CliOptions): Promise<number> {
    const presenter = this.presenter();
    try {
      const mapping = await this.loadMapping(options);
      const text = this.io.readFile(file);
      const parsed = this.container.parseDocument.execute({ text, mapping });

      const documents = parsed.transactionSets.map(
        (transaction) =>
          this.container.projectDocument.execute({
            ast: transaction.ast,
            options: {
              includeEmpty: options.includeEmpty === true,
              coerceTypes: options.coerce !== false,
            },
          }).json,
      );

      this.io.stdout(presenter.presentJson(documents.length === 1 ? documents[0] : documents));
      return parsed.structuralErrors.length > 0 ? EXIT_DOCUMENT_INVALID : EXIT_OK;
    } catch (error) {
      return this.fail(error);
    }
  }

  private async generate(options: CliOptions): Promise<number> {
    const presenter = this.presenter();
    try {
      const mapping = await this.loadMapping(options);
      const generate = {
        includeOptional: options.full === true,
        includeOptionalElements: options.full === true,
        loopIterations: Number(options.iterations ?? '1') || 1,
      };
      const serialize = { lineBreaks: options.pretty === true };

      if (options.invalid === true) {
        const defects = parseDefects(options.defects);
        const result = this.container.generateInvalidDocument.execute({
          mapping,
          defects,
          generate,
          serialize,
        });
        this.emit(result.text, options);
        this.io.stderr(presenter.presentDefects(result.defects));
        return EXIT_OK;
      }

      const result = this.container.generateValidDocument.execute({
        mapping,
        generate,
        serialize,
      });
      this.emit(result.text, options);
      return EXIT_OK;
    } catch (error) {
      return this.fail(error);
    }
  }

  private async describe(options: CliOptions): Promise<number> {
    try {
      const mapping = await this.loadMapping(options);
      this.io.stdout(this.presenter().presentMapping(mapping));
      return EXIT_OK;
    } catch (error) {
      return this.fail(error);
    }
  }

  private async listMappings(): Promise<number> {
    try {
      const found = await this.container.mappingRepository.listMappings();
      if (found.length === 0) {
        this.io.stdout('No mappings found.');
        return EXIT_OK;
      }
      this.io.stdout(
        found.map((id) => `${id.transactionSet}\t${id.version ?? ''}`.trimEnd()).join('\n'),
      );
      return EXIT_OK;
    } catch (error) {
      return this.fail(error);
    }
  }

  private emit(text: string, options: CliOptions): void {
    if (options.out && this.io.writeFile) this.io.writeFile(options.out, text);
    else this.io.stdout(text);
  }

  private async loadMapping(options: CliOptions) {
    if (!options.transactionSet) {
      throw new MappingError(
        'missing_transaction_set',
        'No transaction set given. Pass --transaction-set with the code the mapping declares.',
      );
    }
    return this.container.loadResolvedMapping.execute({
      transactionSet: options.transactionSet,
      ...(options.mappingVersion ? { version: options.mappingVersion } : {}),
      ...(options.partner ? { partner: options.partner } : {}),
    });
  }

  private fail(error: unknown): number {
    this.io.stderr(this.presenter().presentError(error));
    return EXIT_FAILED;
  }
}

interface CliOptions {
  transactionSet?: string;
  mappingVersion?: string;
  partner?: string;
  format?: OutputFormat;
  includeEmpty?: boolean;
  coerce?: boolean;
  invalid?: boolean;
  defects?: string;
  full?: boolean;
  iterations?: string;
  pretty?: boolean;
  out?: string;
}

function parseDefects(value: string | undefined): DefectKind[] | undefined {
  if (!value) return undefined;
  const requested = value.split(',').map((part) => part.trim()).filter(Boolean);
  const unknown = requested.filter((kind) => !ALL_DEFECT_KINDS.includes(kind as DefectKind));
  if (unknown.length > 0) {
    throw new MappingError(
      'unknown_defect_kind',
      `Unknown defect kind(s): ${unknown.join(', ')}. Known kinds: ${ALL_DEFECT_KINDS.join(', ')}.`,
    );
  }
  return requested as DefectKind[];
}
