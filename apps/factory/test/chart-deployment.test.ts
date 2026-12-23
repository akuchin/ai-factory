import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('factory chart deployment', () => {
  const text = readFileSync(
    resolve(__dirname, '../../../charts/ai-factory/charts/factory/templates/deployment.yaml'),
    'utf8',
  );

  it('starts the factory with the settings read only', () => {
    expect(text).toMatch(/\bname:\s*["']?FACTORY_CONFIG_READONLY["']?\s+value:\s*["']true["']/);
  });

  it('does not restart the factory for a change of the settings, because the factory reads the file again', () => {
    expect(text).not.toMatch(/checksum\//);
  });
});
