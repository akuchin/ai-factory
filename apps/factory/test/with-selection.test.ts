import { execFileSync } from 'node:child_process';
import type { ResolvedPipeline } from '@ai-factory/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentInput, AgentResult } from '../src/agent/types';
import { type ActivityEnvOptions, activityEnv, GitEditAgent } from './helpers/activities-env';
import { defaultPipeline } from './helpers/defaults';

type Env = Awaited<ReturnType<typeof activityEnv>>;

class RecordingAgent extends GitEditAgent {
  seen: string[][] = [];
  missing: string[][] = [];
  descriptions: (string | null)[][] = [];
  constructor() {
    super({});
  }
  override async run(input: AgentInput): Promise<AgentResult> {
    this.seen.push((input.repository?.with ?? []).map((w) => w.path));
    this.missing.push((input.repository?.missingWith ?? []).map((w) => w.path));
    this.descriptions.push((input.repository?.with ?? []).map((w) => w.description ?? null));
    return super.run(input);
  }
}

const selecting = (): ResolvedPipeline => ({ ...defaultPipeline('git-edit'), withSelection: 'spec' });

describe('commitSpec stores the approved selection', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const start = async (pipeline = selecting()) => {
    env = await activityEnv({ pipeline });
    env.specs.push({ version: 1, content: '# Spec', mermaidErrors: [], repos: ['api'] });
    return env;
  };

  it('uses the list of the person', async () => {
    const e = await start();
    await e.activities.commitSpec({ taskId: 1, version: 1, by: 'person', repos: ['web'] });
    expect(e.extra.withRepos).toEqual(['web']);
  });

  it('uses the selection of the agent with no list of a person', async () => {
    const e = await start();
    await e.activities.commitSpec({ taskId: 1, version: 1, by: 'auto' });
    expect(e.extra.withRepos).toEqual(['api']);
  });

  it('uses the repos of the story when the selection is null', async () => {
    const e = await start();
    e.specs[0]!.repos = null;
    e.task.story = { key: 's', title: 'S', body: '', acceptance: [], dependsOn: [], areas: [], repos: ['docs'] };
    await e.activities.commitSpec({ taskId: 1, version: 1 });
    expect(e.extra.withRepos).toEqual(['docs']);
  });

  it('stores null with the setting "all"', async () => {
    const e = await start({ ...selecting(), withSelection: 'all' });
    await e.activities.commitSpec({ taskId: 1, version: 1, by: 'person', repos: ['web'] });
    expect(e.extra.withRepos ?? null).toBeNull();
  });
});

describe('the repositories of a run', () => {
  let env: Env | null = null;
  afterEach(() => env?.cleanup());

  const start = async (withRepos: string[] | null, github: ActivityEnvOptions['github'] = undefined) => {
    const agent = new RecordingAgent();
    env = await activityEnv({
      github,
      agents: { 'git-edit': agent },
      pipeline: selecting(),
      docker: true,
      withRepos: ['test/api', 'test/web', 'test/docs'],
    });
    env.extra.withRepos = withRepos;
    const pipeline = selecting();
    const code = (round = 0) => env!.run({ taskId: 1, step: pipeline.code, round, findings: [] });
    const spec = () => env!.run({ taskId: 1, step: pipeline.spec, round: 0, findings: [], specMode: 'new' });
    return { agent, code, spec, env };
  };

  const logs = (e: Env) => e.events(e.runs.at(-1)!.id).flatMap((x) => (x.type === 'log' ? [String(x.text)] : []));

  it('gives all repositories with no stored selection', async () => {
    const { agent, code } = await start(null);
    await code();
    expect(agent.seen).toEqual([['api', 'web', 'docs']]);
  });

  it('gives only the selected repositories and logs the others', async () => {
    const { agent, code, env: e } = await start(['web']);
    await code();
    expect(agent.seen).toEqual([['web']]);
    const text = logs(e);
    expect(text).toContain('With test/api (api) is not in this run: not selected.');
    expect(text).toContain('With test/docs (docs) is not in this run: not selected.');
    expect(text.some((l) => l.startsWith('With test/web in /work/repo/web:'))).toBe(true);
  });

  it('gives the left-out repositories as missingWith, and none with no selection', async () => {
    const { agent, code } = await start(['web']);
    await code();
    expect(agent.missing).toEqual([['api', 'docs']]);
    const none = await start(null);
    await none.code();
    expect(none.agent.missing).toEqual([[]]);
  });

  it('gives a repository that has the task branch', async () => {
    const { agent, code, env: e } = await start(['web']);
    const docs = e.config.repositories[0]!.with.find((w) => w.repo === 'test/docs')!;
    await e.mirror.fetch(docs);
    execFileSync('git', ['-C', e.mirrorPathOf('test/docs'), 'branch', 'factory/1', 'refs/remotes/origin/main']);
    await code();
    expect(agent.seen).toEqual([['web', 'docs']]);
  });

  it('gives all repositories to the spec run', async () => {
    const { agent, spec } = await start(['web']);
    await spec();
    expect(agent.seen).toEqual([['api', 'web', 'docs']]);
  });

  it('gives the GitHub description to the spec run, and no description after an error', async () => {
    const asked: string[] = [];
    const { agent, spec } = await start(null, {
      repositoryDescription: async (r) => {
        asked.push(r.repo);
        if (r.repo === 'test/web') throw new Error('GitHub is down');
        return `About ${r.repo}`;
      },
    });
    await spec();
    expect(asked).toEqual(['test/api', 'test/web', 'test/docs']);
    expect(agent.descriptions).toEqual([['About test/api', null, 'About test/docs']]);
  });

  it('does not ask GitHub for a code run', async () => {
    const asked: string[] = [];
    const { code } = await start(null, {
      repositoryDescription: async (r) => {
        asked.push(r.repo);
        return null;
      },
    });
    await code();
    expect(asked).toEqual([]);
  });
});
