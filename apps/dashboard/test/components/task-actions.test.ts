import type { ProfileDto, TaskDetailDto } from '@ai-factory/shared';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeDto } from '@ai-factory/shared';
import TaskView from '../../src/views/TaskView.vue';
import { button, click, findButton, person, profile, REPO, serve, show, taskDetail } from './app';

const session = vi.hoisted(() => ({ me: null as MeDto | null }));
vi.mock('../../src/composables/useMe', async () => {
  const { computed } = await import('vue');
  return { useMe: () => computed(() => session.me) };
});

const SUBSCRIPTION = `/api/profile/subscriptions/${encodeURIComponent(REPO)}`;
const ACTIONS = ['Stop', 'Retry', 'Cancel', 'Resolve conflicts', 'Fix checks'];
const shownActions = () => ACTIONS.filter((name) => findButton(name));

const open = async (task: Partial<TaskDetailDto>, account: ProfileDto = profile()) => {
  const answers: Record<string, unknown> = {
    'GET /api/tasks/7': taskDetail(task),
    'GET /api/config': { temporalUiUrl: 'http://temporal', temporalNamespace: 'n' },
    'GET /api/profile': account,
    [`PUT ${SUBSCRIPTION}`]: profile({ repos: [REPO] }),
    [`DELETE ${SUBSCRIPTION}`]: profile(),
  };
  const sent = serve(answers);
  const { router } = await show(TaskView, { id: 7 });
  expect(document.body.textContent).toContain('Add a cart');
  return { sent, router, answers };
};

beforeEach(() => {
  session.me = person('approver');
});

describe('the task actions', () => {
  it.each([
    ['Stop', { state: 'coding' }, 'stop'],
    ['Retry', { state: 'failed' }, 'retry'],
    ['Resolve conflicts', { state: 'pr_ready', prConflictBase: 'main' }, 'resolve-conflicts'],
    ['Fix checks', { state: 'pr_ready', prChecksFailed: ['build'] }, 'fix-checks'],
  ] as [string, Partial<TaskDetailDto>, string][])('%s sends its request for this task', async (name, task, path) => {
    const { sent } = await open(task);
    await click(name);
    expect(sent).toEqual([{ method: 'POST', path: `/api/tasks/7/${path}`, body: {} }]);
  });

  it('cancels only after the confirmation', async () => {
    const { sent } = await open({ state: 'coding' });
    await click('Cancel');
    await click('Keep the task');
    expect(sent).toEqual([]);
    await click('Cancel');
    expect(sent).toEqual([]);
    await click('Cancel the task');
    expect(sent).toEqual([{ method: 'POST', path: '/api/tasks/7/cancel', body: {} }]);
  });

  it('accepts no second action while the task did not change', async () => {
    const { sent } = await open({ state: 'coding' });
    await click('Stop');
    expect(button('Stop').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(true);
    await click('Stop');
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['coding', ['Stop', 'Cancel']],
    ['failed', ['Retry', 'Cancel']],
    ['merged', []],
  ] as [TaskDetailDto['state'], string[]][])('a task in %s permits %j', async (state, actions) => {
    await open({ state });
    expect(shownActions()).toEqual(actions);
  });

  it.each(['coding', 'failed', 'pr_ready'] as const)('a viewer can do nothing with a task in %s', async (state) => {
    session.me = person('viewer');
    await open({ state, prConflictBase: 'main', prChecksFailed: ['build'] });
    expect(shownActions()).toEqual([]);
  });

  it('a person can do nothing before the rights are known', async () => {
    session.me = null;
    await open({ state: 'coding' });
    expect(shownActions()).toEqual([]);
  });
});

describe('the bell of a task', () => {
  it.each([
    ['subscribes', [], 'PUT'],
    ['unsubscribes', [REPO], 'DELETE'],
  ] as [string, string[], string][])('%s', async (_name, repos, method) => {
    const { sent } = await open({}, profile({ repos }));
    await click(new RegExp(REPO));
    expect(sent).toEqual([{ method, path: SUBSCRIPTION, body: {} }]);
  });

  it('opens the profile when the person has no email address', async () => {
    const { sent, router } = await open({}, profile({ email: null }));
    await click(new RegExp(REPO));
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/profile'));
    expect(sent).toEqual([]);
  });

  it('does nothing when the factory sends no email', async () => {
    const { sent } = await open({}, profile({ emailEnabled: false }));
    const bell = button(/notifications/);
    expect(bell.disabled).toBe(true);
    bell.click();
    await flushPromises();
    expect(sent).toEqual([]);
  });
});
