/**
 * Mechanical enforcement of the Clean Architecture dependency rule.
 *
 * Convention erodes; this test does not. It reads every file under src/ and
 * checks its imports against the layer it lives in. It needs no ESLint plugin
 * and runs as part of the normal test suite, so a violation fails CI.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..', 'src');

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** All `import ... from '<spec>'` / `export ... from '<spec>'` specifiers. */
function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const specs: string[] = [];
  const re = /(?:^|\n)\s*(?:import|export)\b[^;\n]*?from\s*['"]([^'"]+)['"]/g;
  const bare = /(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;
  for (const m of source.matchAll(re)) specs.push(m[1] as string);
  for (const m of source.matchAll(bare)) specs.push(m[1] as string);
  return specs;
}

/** Resolves a relative import to a src-relative posix path; null for packages. */
function resolveLayerPath(file: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const resolved = join(file, '..', spec);
  return relative(SRC, resolved).split(sep).join('/');
}

const FILES = walk(SRC);
const rel = (f: string) => relative(SRC, f).split(sep).join('/');

const FORBIDDEN_PACKAGES_IN_INNER_LAYERS = [
  'js-yaml',
  'zod',
  'commander',
  'node:fs',
  'fs',
  'node:path',
  'path',
  'node:process',
];

describe('the dependency rule', () => {
  it('finds source files to check', () => {
    expect(FILES.length).toBeGreaterThan(0);
  });

  it('domain/ imports nothing outside domain/', () => {
    const violations: string[] = [];
    for (const file of FILES.filter((f) => rel(f).startsWith('domain/'))) {
      for (const spec of importsOf(file)) {
        const target = resolveLayerPath(file, spec);
        if (target === null) {
          violations.push(`${rel(file)} imports package "${spec}"`);
        } else if (!target.startsWith('domain/')) {
          violations.push(`${rel(file)} imports "${spec}" (${target})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('application/ imports only domain/ and its own ports', () => {
    const violations: string[] = [];
    for (const file of FILES.filter((f) => rel(f).startsWith('application/'))) {
      for (const spec of importsOf(file)) {
        const target = resolveLayerPath(file, spec);
        if (target === null) {
          violations.push(`${rel(file)} imports package "${spec}"`);
          continue;
        }
        const allowed = target.startsWith('domain/') || target.startsWith('application/');
        if (!allowed) violations.push(`${rel(file)} imports "${spec}" (${target})`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('domain/ and application/ import no framework or I/O package', () => {
    const violations: string[] = [];
    for (const file of FILES) {
      const layer = rel(file);
      if (!layer.startsWith('domain/') && !layer.startsWith('application/')) continue;
      for (const spec of importsOf(file)) {
        if (FORBIDDEN_PACKAGES_IN_INNER_LAYERS.includes(spec)) {
          violations.push(`${layer} imports "${spec}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('infrastructure/ (outside the composition root) never imports inward-consuming layers', () => {
    const violations: string[] = [];
    for (const file of FILES.filter((f) => rel(f).startsWith('infrastructure/'))) {
      if (rel(file) === 'infrastructure/di/container.ts') continue;
      for (const spec of importsOf(file)) {
        const target = resolveLayerPath(file, spec);
        if (target === null) continue;
        if (target.startsWith('adapters/') || target.startsWith('application/')) {
          violations.push(`${rel(file)} imports "${spec}" (${target})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('only the composition root constructs concrete repository adapters', () => {
    const violations: string[] = [];
    for (const file of FILES) {
      const name = rel(file);
      if (name === 'infrastructure/di/container.ts') continue;
      for (const spec of importsOf(file)) {
        const target = resolveLayerPath(file, spec);
        if (target?.startsWith('adapters/repositories/')) {
          violations.push(`${name} imports "${spec}" (${target})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('no transaction-specific literal appears anywhere in src/', () => {
    // The engine must stay generic: 850-specific knowledge lives only in YAML.
    const forbidden = ['850', 'PO1', 'PID', 'CTT', 'BEG', 'N1', 'N3', 'N4', 'SAC'];
    const violations: string[] = [];
    for (const file of FILES) {
      const source = readFileSync(file, 'utf8');
      for (const token of forbidden) {
        const re = new RegExp(`(^|[^A-Za-z0-9_])${token}([^A-Za-z0-9_]|$)`, 'g');
        if (re.test(source)) violations.push(`${rel(file)} mentions "${token}"`);
      }
    }
    expect(violations).toEqual([]);
  });
});
