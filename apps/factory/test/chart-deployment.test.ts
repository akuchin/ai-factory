import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('factory chart deployment', () => {
  const text = readFileSync(
    resolve(__dirname, '../../../charts/ai-factory/charts/factory/templates/deployment.yaml'),
    'utf8',
  );

  it('has no checksum annotation and sets the read-only mode (R18)', () => {
    expect(text).not.toContain('checksum/config');
    expect(text).toMatch(/name: FACTORY_CONFIG_READONLY\n\s+value: "true"/);
  });
});
