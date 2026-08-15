#!/usr/bin/env node
/**
 * CLI entry point.
 *
 * Its whole job is to build the real world — argv, the file system, the
 * terminal — and hand it to the controller through the container. All the
 * behaviour lives behind that seam, which is why the CLI itself needs no tests
 * beyond the controller's.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { CliController } from './adapters/cli/cli-controller';
import { createContainer } from './infrastructure/di/container';

async function main(): Promise<void> {
  const container = createContainer({
    ...(process.env.EDI_MAPPINGS_DIR ? { mappingsDirectory: process.env.EDI_MAPPINGS_DIR } : {}),
    ...(process.env.EDI_CODELISTS_DIR
      ? { codeListsDirectory: process.env.EDI_CODELISTS_DIR }
      : {}),
  });

  const controller = new CliController(container, {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: (path, text) => writeFileSync(path, text, 'utf8'),
    color: process.stdout.isTTY === true && process.env.NO_COLOR === undefined,
  });

  const { exitCode } = await controller.run(process.argv.slice(2));
  process.exitCode = exitCode;
}

void main();
