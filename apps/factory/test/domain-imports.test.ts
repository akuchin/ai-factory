import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const MOVED = [
  'Task',
  'IssueRef',
  'FollowedPr',
  'PrReviewInput',
  'PrTestCase',
  'TriageResult',
  'NewPrRound',
  'IssueSnapshot',
  'branchFor',
  'branchOf',
  'epicBranchFor',
];
const STORE_NAMES = ['Store', 'STOPPED_RUN_ERROR', 'CHANGES_CHANNEL', 'NewRun', 'StoredComment', 'FinishedFilter'];

interface Import {
  file: string;
  from: string;
  names: string[];
}

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return files(join(dir, e.name));
    return e.name.endsWith('.ts') ? [join(dir, e.name)] : [];
  });

const importsOf = (file: string): Import[] => {
  const text = readFileSync(file, 'utf8');
  const out: Import[] = [];
  for (const m of text.matchAll(/^(?:import|export)\s+(?:type\s+)?(?:([^'"]*?)\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const names = (m[1] ?? '')
      .replace(/[{}]/g, ' ')
      .split(',')
      .map(
        (n) =>
          n
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0] ?? '',
      )
      .filter(Boolean);
    const spec = m[2] ?? '';
    out.push({ file, from: spec.startsWith('.') ? resolve(dirname(file), spec) : spec, names });
  }
  return out;
};

const all = [...files(join(root, 'src')), ...files(join(root, 'test'))].flatMap(importsOf);
const rel = (p: string) => relative(root, p);

describe('domain imports', () => {
  it('R6: domain/ imports only @ai-factory/shared and its own files', () => {
    const domainDir = join(root, 'src/domain');
    const bad = all
      .filter((i) => i.file.startsWith(`${domainDir}/`))
      .filter((i) => i.from !== '@ai-factory/shared' && dirname(i.from) !== domainDir)
      .map((i) => `${rel(i.file)} imports ${i.from}`);
    expect(bad).toEqual([]);
  });

  it('R8: no moved name comes from db/store, agent/types, or temporal/deps', () => {
    const sources = [join(root, 'src/db/store'), join(root, 'src/agent/types'), join(root, 'src/temporal/deps')];
    const bad = all
      .filter((i) => !i.file.startsWith(`${join(root, 'src/db')}/`) && sources.includes(i.from))
      .filter((i) => i.names.some((n) => MOVED.includes(n)))
      .map((i) => `${rel(i.file)} imports ${i.names.filter((n) => MOVED.includes(n)).join(', ')} from ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });

  it('R9: a file outside src/db/ imports db/store only for a store name', () => {
    const bad = all
      .filter((i) => !i.file.startsWith(`${join(root, 'src/db')}/`) && i.from === join(root, 'src/db/store'))
      .filter((i) => !i.names.some((n) => STORE_NAMES.includes(n)))
      .map((i) => rel(i.file));
    expect(bad).toEqual([]);
  });

  const srcOf = (dir: string) => all.filter((i) => i.file.startsWith(`${join(root, 'src', dir)}/`));

  it('R16: commands/ imports nothing from http/', () => {
    const bad = srcOf('commands')
      .filter((i) => i.from.startsWith(join(root, 'src/http')))
      .map((i) => `${rel(i.file)} imports ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });

  it('R16: commands/ imports from temporal/ only temporal/signals', () => {
    const bad = srcOf('commands')
      .filter((i) => i.from.startsWith(join(root, 'src/temporal')) && i.from !== join(root, 'src/temporal/signals'))
      .map((i) => `${rel(i.file)} imports ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });

  it('R16: only simulation code, main.ts, and startup/ import simulation code', () => {
    const simulated = /\/src\/(agent|github|runner)\/simulated[^/]*$/;
    const bad = all
      .filter((i) => i.file.includes(`${root}/src/`) && simulated.test(i.from))
      .filter(
        (i) =>
          !simulated.test(i.file) &&
          i.file !== join(root, 'src/main.ts') &&
          !i.file.startsWith(join(root, 'src/startup/')),
      )
      .map((i) => `${rel(i.file)} imports ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });

  it('R16: reports/ imports nothing from db/', () => {
    const bad = srcOf('reports')
      .filter((i) => i.from.startsWith(join(root, 'src/db')))
      .map((i) => `${rel(i.file)} imports ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });

  it('R10: temporal/workflow/ imports no Node module, no db, no http, and no GitHub code', () => {
    const bad = srcOf('temporal/workflow')
      .filter(
        (i) =>
          i.from.startsWith('node:') ||
          [join(root, 'src/db'), join(root, 'src/http'), join(root, 'src/github')].some((d) => i.from.startsWith(d)),
      )
      .map((i) => `${rel(i.file)} imports ${rel(i.from)}`);
    expect(bad).toEqual([]);
  });
});
