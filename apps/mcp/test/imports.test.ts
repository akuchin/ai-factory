import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );

describe('imports', () => {
  it('no file of apps/mcp/src imports the factory', () => {
    const src = files(join(import.meta.dirname, '..', 'src'));
    expect(src.length).toBeGreaterThan(5);
    for (const f of src) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/apps\/factory|@ai-factory\/factory/);
    }
  });
});
