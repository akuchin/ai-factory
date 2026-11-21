import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', 'src');
const API = join(__dirname, '..', '..', '..', 'packages', 'shared', 'src', 'api.ts');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

describe('source rules', () => {
  it('T7: only db/store.ts calls store.notify', () => {
    const bad = files(SRC).filter(
      (f) => relative(SRC, f) !== join('db', 'store.ts') && /store\.notify\(/.test(readFileSync(f, 'utf8')),
    );
    expect(bad).toEqual([]);
  });

  it('T7b: only db/changes.ts contains pg_notify', () => {
    const bad = files(SRC).filter(
      (f) =>
        relative(SRC, f) !== join('db', 'changes.ts') && /pg_notify|'factory_changes'/.test(readFileSync(f, 'utf8')),
    );
    expect(bad).toEqual([]);
  });

  it('T7c: no file in src/db has more than 600 lines', () => {
    const big = files(join(SRC, 'db'))
      .map((f) => `${relative(SRC, f)}: ${readFileSync(f, 'utf8').split('\n').length} lines`)
      .filter((l) => Number(/: (\d+) lines/.exec(l)![1]) > 600);
    expect(big).toEqual([]);
  });

  it('T8: no iso(...)! remains', () => {
    const bad = files(SRC).filter((f) => /iso\([^)]*\)!/.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });

  // EpicAction is a type of the shared list EPIC_ACTIONS (R3 of the layers story). The import is erased at build time.
  it('T10: temporal/ imports no name that api.ts exports', () => {
    const exported = new Set(
      [...readFileSync(API, 'utf8').matchAll(/export (?:interface|type|const|function) (\w+)/g)].map((m) => m[1]),
    );
    const used: string[] = [];
    for (const f of files(join(SRC, 'temporal'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(
        /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'@ai-factory\/shared'/g,
      )) {
        for (const part of m[1]!.split(',')) {
          const name = part
            .trim()
            .replace(/^type\s+/, '')
            .split(/\s+as\s+/)[0]!;
          if (exported.has(name) && name !== 'EpicAction') used.push(`${relative(SRC, f)}: ${name}`);
        }
      }
    }
    expect(used).toEqual([]);
  });
});
