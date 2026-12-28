import type { FinishedTasksDto, TaskDto } from '@ai-factory/shared';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOARD_PAGE_SIZE } from '../../src/board';
import BoardView from '../../src/views/BoardView.vue';
import { button, click, findButton, person, REPO, serve, show, taskDetail } from './app';

vi.mock('../../src/composables/useMe', async () => {
  const { computed } = await import('vue');
  return { useMe: () => computed(() => person('approver')) };
});

const NO_MATCH = 'No tasks match the filters.';
const HIDDEN = 'Add a cart';

const finished = (tasks: TaskDto[]): FinishedTasksDto => ({
  tasks,
  done: tasks.length,
  cancelled: 0,
  total: tasks.length,
});

const finishedPath = (query: Record<string, string>) => `GET /api/tasks/finished?${new URLSearchParams(query)}`;

async function open(query: Record<string, string>, tasks = [taskDetail({ state: 'done' })]) {
  const page = { offset: '0', limit: String(BOARD_PAGE_SIZE) };
  const nothing = finished([]);
  serve({
    'GET /api/tasks/live': [],
    'GET /api/repositories': [{ repo: REPO }],
    [finishedPath({ group: 'all', ...page })]: finished(tasks),
    [finishedPath({ group: 'cancelled', ...page })]: nothing,
    [finishedPath({ group: 'all', q: 'nothing', ...page })]: nothing,
    [finishedPath({ group: 'all', repo: 'acme/other', ...page })]: nothing,
    [finishedPath({
      group: 'cancelled',
      repo: 'acme/other',
      q: 'nothing',
      offset: String(BOARD_PAGE_SIZE),
      limit: String(BOARD_PAGE_SIZE),
    })]: nothing,
  });
  const { router } = await show(BoardView, {});
  await router.push({ path: '/', query });
  await flushPromises();
  return router;
}

const text = () => document.body.textContent ?? '';
const searchField = () => document.querySelector<HTMLInputElement>('input[aria-label="Search tasks"]')!;
const selectedTab = () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

afterEach(() => {
  vi.useRealTimers();
});

describe('the empty board', () => {
  it.each([
    ['tab', { tab: 'cancelled' }],
    ['search', { q: 'nothing' }],
    ['repository', { repo: 'acme/other' }],
  ])('names the filters as the cause when the %s hides all tasks', async (_, query) => {
    await open(query);
    await vi.waitFor(() => expect(text()).not.toContain(HIDDEN));
    expect(text()).toContain(NO_MATCH);
    expect(text()).not.toContain('No tasks.');
    expect(findButton('Clear filters')).toBeDefined();
  });

  it.each([
    ['no filter', {}],
    ['an unknown tab', { tab: 'bogus' }],
    ['a search of spaces', { q: '   ' }],
  ])('says only that there are no tasks with %s', async (_, query) => {
    await open(query, []);
    expect(text()).toContain('No tasks.');
    expect(text()).not.toContain(NO_MATCH);
    expect(findButton('Clear filters')).toBeUndefined();
  });
});

describe('the button "Clear filters"', () => {
  it('removes all filters and the page, and shows the tasks again', async () => {
    const router = await open({ tab: 'cancelled', q: 'nothing', repo: 'acme/other', page: '2', keep: '1' });
    await vi.waitFor(() => expect(text()).toContain(NO_MATCH));
    expect(text()).not.toContain(HIDDEN);

    await click('Clear filters');

    await vi.waitFor(() => expect(text()).toContain(HIDDEN));
    expect(router.currentRoute.value.query).toEqual({ keep: '1' });
    expect(searchField().value).toBe('');
    expect(selectedTab()).toContain('All');
    expect(button('Repository').textContent).toContain('All repositories');
  });

  it('drops a search text that is typed just before the click', async () => {
    const router = await open({ tab: 'cancelled' });
    await vi.waitFor(() => expect(text()).toContain(NO_MATCH));
    vi.useFakeTimers();
    searchField().value = 'typed';
    searchField().dispatchEvent(new Event('input'));
    await flushPromises();

    await click('Clear filters');
    await vi.advanceTimersByTimeAsync(1000);

    expect(searchField().value).toBe('');
    expect(router.currentRoute.value.query).toEqual({});
  });
});
