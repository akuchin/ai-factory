import { afterEach, describe, expect, it } from 'vitest';
import type { Pipeline } from '@ai-factory/shared';
import { activityEnv } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

type Env = Awaited<ReturnType<typeof activityEnv>>;

const PIPELINE_YAML = `version: 1
check:
  run: .ai-factory/check.sh
prepare:
  run: .ai-factory/prepare.sh
`;

describe('refreshScripts', () => {
  let env: Env | null = null;
  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  async function setup(files: Record<string, string>) {
    const old = defaultPipeline('simulated');
    const stored: Pipeline = {
      ...old,
      maxFixRounds: 7,
      check: { script: 'old check\n', source: '.ai-factory/check.sh', maxSeconds: 60 },
      prepare: { script: 'old prepare\n', source: '.ai-factory/prepare.sh', maxSeconds: 60 },
    };
    const e = await activityEnv({
      pipeline: stored,
      github: {
        defaultBranchReader: async () => ({
          branch: 'main',
          sha: 'a'.repeat(40),
          read: async (path: string) => files[path] ?? null,
        }),
      },
    });
    env = e;
    return e;
  }

  const stored = async (e: Env) => (await e.store.tasks.getTaskExtra(1)).pipeline;

  it('takes the check and prepare scripts of the default branch and keeps the other settings', async () => {
    const e = await setup({
      '.ai-factory/pipeline.yaml': PIPELINE_YAML,
      '.ai-factory/check.sh': 'new check\n',
      '.ai-factory/prepare.sh': 'new prepare\n',
    });
    expect(await e.env.run(e.activities.refreshScripts, { taskId: 1 })).toEqual({ ok: true, changed: true });
    const p = await stored(e);
    expect(p?.check).toMatchObject({ script: 'new check\n', source: '.ai-factory/check.sh' });
    expect(p?.prepare).toMatchObject({ script: 'new prepare\n', source: '.ai-factory/prepare.sh' });
    expect(p?.maxFixRounds).toBe(7);
  });

  it('a round refresh stores the commit of each script and tells that the text changed', async () => {
    const e = await setup({
      '.ai-factory/pipeline.yaml': PIPELINE_YAML,
      '.ai-factory/check.sh': 'new check\n',
      '.ai-factory/prepare.sh': 'old prepare\n',
    });
    expect(await e.env.run(e.activities.refreshScripts, { taskId: 1, when: 'round' })).toEqual({
      ok: true,
      changed: true,
    });
    const p = await stored(e);
    expect(p?.check).toMatchObject({ script: 'new check\n', sha: 'aaaaaaa' });
    expect(p?.prepare).toMatchObject({ script: 'old prepare\n', sha: 'aaaaaaa' });
  });

  it('a round refresh with the same text tells that nothing changed', async () => {
    const e = await setup({
      '.ai-factory/pipeline.yaml': PIPELINE_YAML,
      '.ai-factory/check.sh': 'old check\n',
      '.ai-factory/prepare.sh': 'old prepare\n',
    });
    expect(await e.env.run(e.activities.refreshScripts, { taskId: 1, when: 'round' })).toEqual({
      ok: true,
      changed: false,
    });
  });

  it('a failed round refresh gives the new round error text and keeps the old scripts', async () => {
    const e = await setup({ '.ai-factory/pipeline.yaml': PIPELINE_YAML, '.ai-factory/prepare.sh': 'new prepare\n' });
    const r: { ok: boolean; error?: string } = await e.env.run(e.activities.refreshScripts, {
      taskId: 1,
      when: 'round',
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(
      /^The new round cannot read the check and prepare scripts, so it uses the earlier scripts: .*check\.sh/,
    );
    expect((await stored(e))?.check?.script).toBe('old check\n');
  });

  it('a missing script gives an error and keeps the old scripts', async () => {
    const e = await setup({ '.ai-factory/pipeline.yaml': PIPELINE_YAML, '.ai-factory/prepare.sh': 'new prepare\n' });
    const r: { ok: boolean; error?: string } = await e.env.run(e.activities.refreshScripts, { taskId: 1 });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/^"Retry" cannot read the check and prepare scripts: .*check\.sh/);
    expect((await stored(e))?.check?.script).toBe('old check\n');
  });
});
