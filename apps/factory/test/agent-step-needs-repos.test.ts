import { afterEach, describe, expect, it } from 'vitest';
import { ZERO_USAGE } from '@ai-factory/shared';
import type { Agent, AgentInput, AgentResult } from '../src/agent/types';
import { activityEnv } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

type Env = Awaited<ReturnType<typeof activityEnv>>;
let current: Env | null = null;
afterEach(() => {
  current?.cleanup();
  current = null;
});

const enc = new TextEncoder();

class AskingAgent implements Agent {
  readonly id = 'asking';
  readonly requiredRunnerType = null;
  readonly usesRepository = true;
  readonly usesWorkspaceInputs = false;
  readonly defaultImage = 'test/asking';
  constructor(private readonly answer: Partial<AgentResult>) {}
  modelFor(): string | null {
    return null;
  }
  async run(_input: AgentInput): Promise<AgentResult> {
    return {
      outcome: 'needs_repos',
      summary: 'Needs more.',
      checkpoint: null,
      outputs: {},
      findings: [],
      usage: ZERO_USAGE,
      ...this.answer,
    };
  }
}

const asking = (repos: string | undefined, more: Partial<AgentResult> = {}) =>
  new AskingAgent({
    outputs: repos === undefined ? {} : { 'out/repos.json': enc.encode(repos) },
    ...more,
  });

const open = async (agent: Agent, o: { selection?: 'all' | 'spec'; selected?: string[] | null } = {}) => {
  const pipeline = {
    ...defaultPipeline('simulated'),
    withSelection: o.selection ?? 'spec',
  };
  const t = await activityEnv({
    agents: { asking: agent },
    withRepos: ['test/api', 'test/web'],
    pipeline,
  });
  current = t;
  t.extra.withRepos = o.selected === undefined ? [] : o.selected;
  return t;
};
const logs = (t: Env) => t.events(t.runs[0]!.id).flatMap((e) => (e.type === 'log' ? [String(e.text)] : []));
const step = (t: Env, role: 'code' | 'spec' = 'code') => t.stepInput(role, { agent: 'asking' });

describe('runAgentStep with the outcome needs_repos', () => {
  it('R3: a correct file gives neededRepos with no duplicates, the run row, and a log line', async () => {
    const t = await open(asking('["api","web","api"]'));
    const r = await t.run(step(t));
    expect(r.outcome).toBe('needs_repos');
    expect(r.neededRepos).toEqual(['api', 'web']);
    expect(t.runs[0]).toMatchObject({
      state: 'failed',
      neededRepos: ['api', 'web'],
    });
    expect(logs(t)).toContain(
      'The agent asks for the repositories api, web. The factory adds them to the task and starts the run again.',
    );
  });

  it('R3: the role spec cannot ask', async () => {
    const t = await open(asking('["api"]'));
    const r = await t.run(step(t, 'spec'));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/role "spec" cannot ask/);
  });

  it('R3, R5: the stored withSelection "all" refuses the ask, also when the default is "spec"', async () => {
    const t = await open(asking('["api"]'), { selection: 'all' });
    const r = await t.run(step(t));
    expect(r.outcome).toBe('failed');
    expect(r.error).toMatch(/withSelection is not "spec"/);
    expect(r.neededRepos).toBeUndefined();
  });

  it('R3: a missing file gives failed', async () => {
    const t = await open(asking(undefined));
    const r = await t.run(step(t));
    expect(r).toMatchObject({
      outcome: 'failed',
      error: expect.stringMatching(/did not write out\/repos\.json/),
    });
  });

  it('R3: an invalid file gives failed', async () => {
    const t = await open(asking('{"api":1}'));
    const r = await t.run(step(t));
    expect(r).toMatchObject({
      outcome: 'failed',
      error: expect.stringMatching(/out\/repos\.json is not correct/),
    });
  });

  it('R3: an unknown name gives failed', async () => {
    const t = await open(asking('["db"]'));
    const r = await t.run(step(t));
    expect(r).toMatchObject({
      outcome: 'failed',
      error: expect.stringMatching(/"db" is not a path/),
    });
  });

  it('R3: paths that are already in the run give failed', async () => {
    const t = await open(asking('["api"]'), { selected: null });
    const r = await t.run(step(t));
    expect(r).toMatchObject({
      outcome: 'failed',
      error: expect.stringMatching(/already in the run/),
    });
  });

  it('T8: a needs_repos run imports no branch and saves no checkpoint', async () => {
    const t = await open(
      asking('["api"]', {
        branchBundle: new Uint8Array([1, 2, 3]),
        checkpoint: enc.encode('notes'),
      }),
    );
    const r = await t.run(step(t));
    expect(r.outcome).toBe('needs_repos');
    expect(t.branches).toEqual([]);
    expect(t.checkpoints).toEqual([]);
    expect(t.pushed.size).toBe(0);
  });
});
