import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const declarations = new URL('../components.d.ts', import.meta.url);
const { resolve } = createRequire(declarations);

const resolves = (path: string) => {
  try {
    resolve(path);
    return true;
  } catch {
    return false;
  }
};

describe('the types of the global components', () => {
  it('name only files that exist, in paths with no version of the package', () => {
    const paths = [...readFileSync(declarations, 'utf8').matchAll(/import\('([^']+)'\)/g)].map((m) => m[1] ?? '');
    expect(paths).not.toHaveLength(0);
    expect(paths.filter((path) => !resolves(path))).toEqual([]);
    expect(paths.filter((path) => path.includes('node_modules'))).toEqual([]);
  });
});
