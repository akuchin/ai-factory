import type { EnvironmentCheckReport } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import EnvironmentCheck from '../../src/components/repositories/EnvironmentCheck.vue';
import { click, findButton, REPO, serve, show } from './app';

const report = {
  repo: REPO,
  state: 'failed',
  branch: 'default',
  runner: 'linux-1',
  image: null,
  secrets: true,
  error: null,
  steps: [
    {
      id: 'prepare',
      status: 'fail',
      exitCode: 127,
      seconds: 3,
      detail: '',
      tail: ['pnpm: command missing'],
      findings: [{ title: 'No tool pnpm', file: 'prepare.sh', line: 4 }],
    },
  ],
  notFound: ['java: not found'],
} as unknown as EnvironmentCheckReport;

const open = async (admin: boolean) => {
  const sent = serve({ 'GET /api/repositories/acme/app/bootstrap': { pr: null } });
  await show(EnvironmentCheck, { repo: REPO, report, admin });
  return sent;
};

describe('the environment check of a repository', () => {
  it('shows why a step failed', async () => {
    await open(false);
    const text = document.body.textContent;
    for (const part of ['127', 'pnpm: command missing', 'No tool pnpm', 'prepare.sh', 'java: not found']) {
      expect(text).toContain(part);
    }
  });

  it('starts only from the button of an admin', async () => {
    await open(false);
    expect(findButton('Check environment')).toBeUndefined();
    const sent = await open(true);
    await click('Check environment');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', body: { branch: 'default' } });
  });
});
