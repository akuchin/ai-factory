import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CHART = resolve(__dirname, '../../../charts/ai-factory/charts/factory');

function hasHelm(): boolean {
  try {
    execFileSync('helm', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    if (process.env.CI) throw new Error('No helm for the chart tests.');
    return false;
  }
}

function render(persistence: object, config: object): string {
  const values = join(mkdtempSync(join(tmpdir(), 'chart-')), 'values.json');
  writeFileSync(values, JSON.stringify({ persistence, config: JSON.stringify(config), global: GLOBAL }));
  return execFileSync('helm', ['template', 'factory', CHART, '-f', values], { encoding: 'utf8', stdio: 'pipe' });
}

const GLOBAL = { externalDatabase: {}, externalTemporal: {} };
const S3 = { storage: { type: 's3' } };

describe.skipIf(!hasHelm())('the data volume of the chart', () => {
  it.each([
    ['by default', {}],
    ['when the key "enabled" is missing', { enabled: null }],
  ])('is a volume claim %s', (_, persistence) => {
    const out = render(persistence, {});
    expect(out).toContain('kind: PersistentVolumeClaim');
    expect(out).toContain('claimName: factory-factory-data');
  });

  it('is an emptyDir with a cloud store, also with an existing claim', () => {
    const out = render({ enabled: false, existingClaim: 'old-data' }, S3);
    expect(out).not.toContain('PersistentVolumeClaim');
    expect(out).not.toContain('old-data');
    expect(out).toMatch(/- name: data\s+emptyDir: \{\}/);
  });

  it.each([
    ['the file store', { storage: { type: 'file' } }],
    ['no storage', {}],
    ['only runLogs in a cloud', { runLogs: { store: 'azure-blob' } }],
  ])('cannot be removed with %s', (_, config) => {
    expect(() => render({ enabled: false }, config)).toThrow(/needs a cloud store\. Set storage/);
  });
});
