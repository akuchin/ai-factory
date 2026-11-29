import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { BOOTSTRAP_TEMPLATES_DIR, readBootstrapFiles } from '../src/bootstrap/templates';
import { PipelineFile, overLimits } from '../src/pipeline/schema';
import { DEFAULTS } from './helpers/defaults';

const read = (name: string) => readFileSync(new URL(name, BOOTSTRAP_TEMPLATES_DIR), 'utf8');

describe('bootstrap templates', () => {
  it('R2: pipeline.yaml is valid and inside the default limits', () => {
    const value = parse(read('pipeline.yaml'));
    expect(PipelineFile.safeParse(value).success).toBe(true);
    expect(overLimits(value, DEFAULTS.pipelineLimits)).toEqual([]);
    expect(value).toMatchObject({ version: 1, check: { run: '.ai-factory/check.sh' } });
    expect(Object.keys(value.steps)).toEqual(['code', 'review']);
  });

  it('R3: check.sh starts with a shebang and exits with code 1', () => {
    const text = read('check.sh');
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(text).toContain('set -eu');
    const run = spawnSync('sh', [fileURLToPath(new URL('check.sh', BOOTSTRAP_TEMPLATES_DIR))], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('not complete');
  });

  it('R4: the image does not exclude the templates, and the loader finds both files', async () => {
    const ignore = readFileSync(new URL('../../../.dockerignore', import.meta.url), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    const excludes = ignore.filter((p) => {
      const pattern = p.replace(/^\/|\/$/g, '');
      return ['apps', 'apps/factory', 'apps/factory/templates', 'templates', '**/templates', '**/ai-factory'].includes(
        pattern,
      );
    });
    expect(excludes).toEqual([]);
    const files = await readBootstrapFiles();
    expect(files.map((f) => [f.path, f.executable])).toEqual([
      ['.ai-factory/pipeline.yaml', false],
      ['.ai-factory/check.sh', true],
    ]);
  });
});
