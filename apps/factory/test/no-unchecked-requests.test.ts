import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '../src/http');
const CAST = /\b(?:req|request)\b[\s)]*[?!]?\.(?:params|query|body)\b[\s)]*as\b(?!\s+const\b)/g;

const castsIn = (text: string) => [...text.matchAll(CAST)].map((m) => m[0]);

describe('HTTP input checks', () => {
  it.each([
    'req.params as { id: string }',
    '(req.query) as { q: string }',
    'req.body as Body',
    '(\n  req.body\n) as Body',
  ])('finds the cast %j', (text) => {
    expect(castsIn(text)).toHaveLength(1);
  });

  it('no route casts the parameters, the query, or the body of a request', () => {
    const names = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.ts'));
    const found = names.flatMap((n) => castsIn(readFileSync(join(root, n), 'utf8')).map((cast) => `${n}: ${cast}`));
    expect(names).toContain('routes/spec.ts');
    expect(found).toEqual([]);
  });
});
