/**
 * Reads plain text files.
 *
 * Kept separate from the YAML reader because sample documents are not YAML and
 * should not be parsed as such — the file reader's whole job is to hand back
 * bytes without opinion.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

export class TextReadError extends Error {
  readonly path: string;

  constructor(path: string, message: string, options?: { cause?: unknown }) {
    super(`${message} (${path})`);
    this.name = 'TextReadError';
    this.path = path;
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export interface TextFileReader {
  readText(path: string): string;
  listFiles(directory: string, extension: string): string[];
  exists(path: string): boolean;
}

export function createTextFileReader(): TextFileReader {
  return {
    readText(path: string): string {
      try {
        return readFileSync(path, 'utf8');
      } catch (cause) {
        throw new TextReadError(path, 'Could not read file', { cause });
      }
    },

    listFiles(directory: string, extension: string): string[] {
      let entries: string[];
      try {
        entries = readdirSync(directory);
      } catch (cause) {
        throw new TextReadError(directory, 'Could not list directory', { cause });
      }
      const wanted = extension.toLowerCase();
      return entries
        .filter((entry) => extname(entry).toLowerCase() === wanted)
        .map((entry) => join(directory, entry))
        .filter((path) => statSync(path).isFile())
        .sort();
    },

    exists(path: string): boolean {
      try {
        statSync(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}
