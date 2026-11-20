import { afterEach, describe, expect, it } from 'vitest';
import { activityEnv, GitEditAgent } from './helpers/activities-env';

type Env = Awaited<ReturnType<typeof activityEnv>>;
let current: Env | null = null;
afterEach(() => {
  current?.cleanup();
  current = null;
});

const open = async (...a: Parameters<typeof activityEnv>) => (current = await activityEnv(...a));
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
  expect(ok()).toBe(true);
};
const agents = { 'git-edit': new GitEditAgent({ 'a.txt': 'a' }) };

describe('runAgentStep with the runner labels', () => {
  it('R8, R9: waits with "No runners", then runs after the pool gets the label', async () => {
    const t = await open({ docker: true, agents, repoLabels: ['java'] });
    const result = t.run(t.stepInput('code', { agent: 'git-edit' }));
    await until(() => t.waitingFor.length > 0);
    expect(t.waitingFor).toEqual(['No runners (labels: java)']);
    for (const r of t.config.runners) if (r.name === 'test-docker') r.labels = ['java'];
    expect((await result).outcome).toBe('succeeded');
    expect(t.waitingFor).toEqual(['No runners (labels: java)', null]);
    const texts = t.events(t.runs[0]!.id).flatMap((e) => (e.type === 'log' ? [e.text] : []));
    expect(texts.filter((x) => String(x).startsWith('No runners'))).toEqual(['No runners (labels: java).']);
  });

  it('R5: a repository with no labels waits with "labels: none"', async () => {
    const t = await open({ repoLabels: [] });
    const result = t.run(t.stepInput('code')).catch((e: unknown) => e);
    await until(() => t.waitingFor.length > 0);
    expect(t.waitingFor).toEqual(['No runners (labels: none)']);
    t.env.cancel();
    await result;
  });

  it('R6: a real agent does not use a matching runner of the type simulated', async () => {
    const t = await open({ agents, repoLabels: ['test-sim'] });
    const result = t.run(t.stepInput('code', { agent: 'git-edit' })).catch((e: unknown) => e);
    await until(() => t.waitingFor.length > 0);
    expect(t.waitingFor).toEqual(['No runners (labels: test-sim)']);
    t.env.cancel();
    await result;
  });
});
