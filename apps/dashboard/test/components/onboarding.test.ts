import type { OnboardingReport, RepoCheck } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import BootstrapButton from '../../src/components/repositories/BootstrapButton.vue';
import Report from '../../src/components/repositories/OnboardingReport.vue';
import { click, findButton, REPO, serve, show } from './app';

const checks = [{ id: 'config_folder', status: 'fail' }] as unknown as RepoCheck[];
const report = (over: Partial<OnboardingReport>): OnboardingReport =>
  ({
    repo: REPO,
    state: 'running',
    phase: 'smoke',
    round: 2,
    maxRounds: 3,
    rounds: [],
    problems: [],
    decisions: [],
    pr: null,
    error: null,
    ...over,
  }) as OnboardingReport;
const routes = { 'GET /api/repositories/acme/app/bootstrap': { pr: null } };
const choice = () =>
  [...document.body.querySelectorAll('label')].find((l) => l.textContent?.trim() === 'With an agent');

describe('the onboarding of a repository', () => {
  it('starts the agent mode that the admin selects', async () => {
    const sent = serve({ ...routes, 'POST /api/repositories/acme/app/bootstrap': report({}) });
    await show(BootstrapButton, { repo: REPO, checks, write: true });
    choice()?.click();
    await click('Bootstrap .ai-factory/');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', body: { mode: 'agent' } });
  });

  it('has no agent mode for a repository that is not saved', async () => {
    serve(routes);
    await show(BootstrapButton, { repo: REPO, checks, write: true, item: { repo: REPO } });
    expect(choice()).toBeUndefined();
    expect(findButton('Bootstrap .ai-factory/')).toBeDefined();
  });

  it('shows the round and the phase during a run and turns the button off', async () => {
    serve(routes);
    await show(BootstrapButton, { repo: REPO, checks, write: true, onboarding: report({}) });
    expect(document.body.textContent).toContain('round 2 of 3, the smoke run');
    expect((findButton('Bootstrap .ai-factory/') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the final report with agent text as plain text', async () => {
    await show(Report, {
      report: report({
        state: 'unresolved',
        rounds: [{ round: 1, result: 'failed', sha: 'a', steps: [], errors: [] }],
        problems: [{ title: 'No Java', detail: '<img src=x>' }],
        decisions: [{ title: 'Slow tests', detail: 'Left out.' }],
        pr: { number: 7, url: 'https://github.test/pull/7', draft: true },
      }),
    });
    const text = document.body.textContent;
    for (const part of ['unresolved', 'Round 1: failed', 'No Java', '<img src=x>', 'Slow tests', 'Draft PR #7']) {
      expect(text).toContain(part);
    }
    expect(document.body.querySelector('img')).toBeNull();
  });
});
