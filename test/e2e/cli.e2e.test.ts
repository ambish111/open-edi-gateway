/**
 * CLI end-to-end, driven through injected I/O.
 *
 * The controller takes its streams and file reads as collaborators, so the whole
 * command surface can be exercised without spawning a process or capturing
 * global stdout — while still running the real container, real YAML and real
 * mapping files underneath.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CliController, type CliIo } from '../../src/adapters/cli/cli-controller';
import { createContainer } from '../../src/infrastructure/di/container';

const ROOT = join(__dirname, '..', '..');
const FIXTURES = join(__dirname, 'fixtures');

interface Harness {
  run(...argv: string[]): Promise<{ exitCode: number; out: string; err: string }>;
  written: Map<string, string>;
}

function harness(): Harness {
  const container = createContainer({
    mappingsDirectory: join(ROOT, 'mappings'),
    codeListsDirectory: join(ROOT, 'codelists'),
  });

  return {
    written: new Map<string, string>(),
    async run(...argv: string[]) {
      const out: string[] = [];
      const err: string[] = [];
      const io: CliIo = {
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        readFile: (path) => readFileSync(path, 'utf8'),
        writeFile: (path, text) => this.written.set(path, text),
        color: false,
      };
      const { exitCode } = await new CliController(container, io).run(argv);
      return { exitCode, out: out.join('\n'), err: err.join('\n') };
    },
  };
}

let cli: Harness;
beforeEach(() => {
  cli = harness();
});

const SAMPLE = join(FIXTURES, '850-sample.edi');
const MALFORMED = join(FIXTURES, '850-malformed.edi');

describe('cli: validate', () => {
  it('exits 0 and says so for a conforming document', async () => {
    const { exitCode, out } = await cli.run('validate', '-t', '850', SAMPLE);

    expect(exitCode).toBe(0);
    expect(out).toContain('Purchase Order');
    expect(out).toContain('1 transaction set');
    expect(out).toContain('No problems found');
  });

  it('exits 1 and lists the problems for a malformed document', async () => {
    const { exitCode, out } = await cli.run('validate', '-t', '850', MALFORMED);

    expect(exitCode).toBe(1);
    expect(out).toContain('occurs_max');
    expect(out).toContain('unexpected_segment');
    expect(out).toContain('header.transaction_purpose_code');
    expect(out).toMatch(/\d+ errors\./);
  });

  it('attributes each content error to its segment and element', async () => {
    const { out } = await cli.run('validate', '-t', '850', MALFORMED);

    expect(out).toContain('[BEG01]');
    expect(out).toContain('line_items[0].quantity');
  });

  it('emits machine-readable output with --format json', async () => {
    const { exitCode, out } = await cli.run('validate', '-t', '850', '-f', 'json', MALFORMED);
    const report = JSON.parse(out) as {
      valid: boolean;
      transactionSet: string;
      structuralErrors: unknown[];
      validationErrors: unknown[];
    };

    expect(exitCode).toBe(1);
    expect(report.valid).toBe(false);
    expect(report.transactionSet).toBe('850');
    expect(report.structuralErrors.length).toBeGreaterThan(0);
    expect(report.validationErrors.length).toBeGreaterThan(0);
  });

  it('applies a partner overlay when asked', async () => {
    const { exitCode, out } = await cli.run('validate', '-t', '850', '-p', 'ACME', SAMPLE);

    expect(exitCode).toBe(0);
    expect(out).toContain('partner ACME');
  });

  it('exits 2 when the transaction set is missing', async () => {
    const { exitCode, err } = await cli.run('validate', SAMPLE);

    expect(exitCode).toBe(2);
    expect(err).toContain('No transaction set given');
  });

  it('exits 2 when the mapping does not exist', async () => {
    const { exitCode, err } = await cli.run('validate', '-t', '999', SAMPLE);

    expect(exitCode).toBe(2);
    expect(err).toContain('No mapping for transaction set "999"');
  });

  it('exits 2 when the file cannot be read', async () => {
    const { exitCode, err } = await cli.run('validate', '-t', '850', '/no/such/file.edi');

    expect(exitCode).toBe(2);
    expect(err).toContain('error:');
  });
});

describe('cli: parse', () => {
  it('prints the projected JSON', async () => {
    const { exitCode, out } = await cli.run('parse', '-t', '850', SAMPLE);
    const json = JSON.parse(out) as Record<string, Record<string, unknown>>;

    expect(exitCode).toBe(0);
    expect(json.header!.purchase_order_number).toBe('PO-88123');
    expect(Array.isArray(json.line_items)).toBe(true);
  });

  it('keeps values as strings with --no-coerce', async () => {
    const { out } = await cli.run('parse', '-t', '850', '--no-coerce', SAMPLE);
    const json = JSON.parse(out) as { line_items: Record<string, unknown>[] };

    expect(json.line_items[0]!.quantity).toBe('48');
  });

  it('keeps empty elements with --include-empty', async () => {
    const { out } = await cli.run('parse', '-t', '850', '--include-empty', SAMPLE);
    const json = JSON.parse(out) as { line_items: Record<string, unknown>[] };

    expect(Object.keys(json.line_items[1]!)).toContain('product_id_2');
  });
});

describe('cli: generate', () => {
  it('generates a document that its own validate command accepts', async () => {
    const target = '/generated.edi';
    const generated = await cli.run('generate', '-t', '850', '--full', '-o', target);
    expect(generated.exitCode).toBe(0);

    const text = cli.written.get(target);
    expect(text).toBeDefined();
    expect(text).toContain('ST*850*');

    // Feed it back in through the CLI, reading from the in-memory write.
    const container = createContainer({
      mappingsDirectory: join(ROOT, 'mappings'),
      codeListsDirectory: join(ROOT, 'codelists'),
    });
    const out: string[] = [];
    const { exitCode } = await new CliController(container, {
      stdout: (t) => out.push(t),
      stderr: () => undefined,
      readFile: () => text as string,
      color: false,
    }).run(['validate', '-t', '850', target]);

    expect(exitCode).toBe(0);
    expect(out.join('\n')).toContain('No problems found');
  });

  it('writes one segment per line with --pretty', async () => {
    const { out } = await cli.run('generate', '-t', '850', '--pretty');

    expect(out.split('\n').length).toBeGreaterThan(3);
    expect(out).toContain('ISA*');
  });

  it('injects the requested defects and reports them on stderr', async () => {
    const { exitCode, out, err } = await cli.run(
      'generate',
      '-t',
      '850',
      '--invalid',
      '--defects',
      'invalid_code,invalid_type',
      '--full',
    );

    expect(exitCode).toBe(0);
    expect(err).toContain('invalid_code');
    expect(err).toContain('invalid_type');
    expect(out).toContain('ST*850*');
  });

  it('rejects an unknown defect kind with a helpful message', async () => {
    const { exitCode, err } = await cli.run(
      'generate',
      '-t',
      '850',
      '--invalid',
      '--defects',
      'not_a_defect',
    );

    expect(exitCode).toBe(2);
    expect(err).toContain('Unknown defect kind(s): not_a_defect');
    expect(err).toContain('Known kinds:');
  });
});

describe('cli: describe and mappings', () => {
  it('prints the mapping outline', async () => {
    const { exitCode, out } = await cli.run('describe', '-t', '850');

    expect(exitCode).toBe(0);
    expect(out).toContain('850 — Purchase Order');
    expect(out).toContain('N1_LOOP');
    expect(out).toContain('SAC_LOOP');
    expect(out).toContain('Conditional rules');
    expect(out).toContain('code lists loaded');
  });

  it('shows the overlay’s tightened bounds and codes', async () => {
    const base = await cli.run('describe', '-t', '850');
    const acme = await cli.run('describe', '-t', '850', '-p', 'ACME');

    expect(base.out).toContain('N1_LOOP [0..200]');
    expect(acme.out).toContain('N1_LOOP [1..10]');
    expect(acme.out).toContain('codes:[SA,BK]');
  });

  it('lists the available mappings', async () => {
    const { exitCode, out } = await cli.run('mappings');

    expect(exitCode).toBe(0);
    expect(out).toContain('850');
    expect(out).toContain('x12-4010');
  });
});

describe('cli: usage', () => {
  it('exits 0 for --help', async () => {
    const { exitCode } = await cli.run('--help');
    expect(exitCode).toBe(0);
  });

  it('exits 2 for an unknown command', async () => {
    const { exitCode, err } = await cli.run('frobnicate');

    expect(exitCode).toBe(2);
    expect(err).toContain('error:');
  });
});
