import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');
const LAZY = ['yaml-editor-theme.ts', 'yaml-schema-extension.ts'];
const STATIC_IMPORT =
  /^\s*(?:import|export)\s(?!type\b)(?:[^'";]*?\sfrom\s*)?['"](?:codemirror|@codemirror\/[^'"]+|[^'"]*\/(?:yaml-editor-theme|yaml-schema-extension))['"]/m;

it('loads the YAML editor only when a page shows it', () => {
  const names = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((n) => /\.(ts|vue)$/.test(n));
  const bad = names.filter((n) => !LAZY.includes(n) && STATIC_IMPORT.test(readFileSync(join(SRC, n), 'utf8')));
  expect(names).toEqual(expect.arrayContaining(LAZY));
  expect(bad).toEqual([]);
});
