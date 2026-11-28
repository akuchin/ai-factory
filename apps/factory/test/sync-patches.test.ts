import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { syncTimeout } from '../src/temporal/workflow/runtime';

const dir = fileURLToPath(new URL('../src/temporal/workflow/', import.meta.url));
const REMOVED = [
  'task-push-sync',
  'task-push-conflict',
  'pr-conflict-round',
  'pr-round-sync',
  'empty-conflict-round',
  'epic-final-sync',
];

describe('the removed Temporal patches', () => {
  it('R13: no file of the workflow has a name or a patched() call of them', () => {
    for (const f of readdirSync(dir)) {
      const text = readFileSync(`${dir}${f}`, 'utf8');
      for (const name of REMOVED) expect(text, `${f} has ${name}`).not.toContain(name);
    }
  });

  it('R12: the timeout of the sync activity is prepare + check + 600 seconds, in milliseconds', () => {
    const limit = (maxSeconds: number) => ({ script: 'true', source: 'x', maxSeconds });
    expect(syncTimeout(limit(100), limit(200))).toBe(900_000);
    expect(syncTimeout(null, limit(200))).toBe(800_000);
    expect(syncTimeout(null, null)).toBe(600_000);
  });
});
