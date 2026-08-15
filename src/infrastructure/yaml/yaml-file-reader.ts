/**
 * Thin wrapper over js-yaml + fs.
 *
 * The only place in the codebase that touches the file system for mapping data.
 * It knows nothing about mappings or code lists — it returns `unknown`, and the
 * schema layer decides whether that shape is acceptable.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { load } from 'js-yaml';

export class YamlReadError extends Error {
  readonly path: string;

  constructor(path: string, message: string, options?: { cause?: unknown }) {
    super(`${message} (${path})`);
    this.name = 'YamlReadError';
    this.path = path;
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export interface YamlFileReader {
  readYaml(path: string): unknown;
  listYamlFiles(directory: string): string[];
  exists(path: string): boolean;
}

const YAML_EXTENSIONS = new Set(['.yaml', '.yml']);

export function createYamlFileReader(): YamlFileReader {
  return {
    readYaml(path: string): unknown {
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch (cause) {
        throw new YamlReadError(path, 'Could not read file', { cause });
      }
      try {
        return load(text, { filename: path });
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new YamlReadError(path, `Invalid YAML: ${detail}`, { cause });
      }
    },

    listYamlFiles(directory: string): string[] {
      let entries: string[];
      try {
        entries = readdirSync(directory);
      } catch (cause) {
        throw new YamlReadError(directory, 'Could not list directory', { cause });
      }
      return entries
        .filter((entry) => YAML_EXTENSIONS.has(extname(entry).toLowerCase()))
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
