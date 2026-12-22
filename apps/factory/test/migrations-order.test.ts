import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const files = readdirSync(fileURLToPath(new URL('../migrations', import.meta.url))).filter((f) => f.endsWith('.sql'));

describe('migrations', () => {
  it('each migration has its own number', () => {
    const numbers = files.map((f) => f.split('_')[0]);
    const repeated = numbers.filter((n, i) => numbers.indexOf(n) !== i);
    expect(repeated).toEqual([]);
  });
});
