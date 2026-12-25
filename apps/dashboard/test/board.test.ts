import { describe, expect, it, vi } from 'vitest';
import { type FinishedTasksDto, issueLabel, matchesText, type TaskDto } from '@ai-factory/shared';
import {
  type BoardFilter,
  boardLoader,
  finishedRows,
  liveRows,
  pageCount,
  pageWindow,
  parsePage,
  parseTab,
  reviewLink,
  tabCount,
  tableLines,
  tasksOfGroup,
  type FinishedQuery,
} from '../src/board';

describe('pageWindow', () => {
  it('fills the first page with the live rows and then the finished rows', () => {
    expect(pageWindow(1, 10, 4)).toEqual({ live: { start: 0, end: 4 }, finished: { offset: 0, limit: 6 } });
  });

  it('takes no finished row while the live rows fill the page', () => {
    expect(pageWindow(1, 10, 25)).toEqual({ live: { start: 0, end: 10 }, finished: { offset: 0, limit: 0 } });
  });

  it('starts the finished rows after the part that the earlier page showed', () => {
    expect(pageWindow(3, 10, 25)).toEqual({ live: { start: 20, end: 25 }, finished: { offset: 0, limit: 5 } });
    expect(pageWindow(4, 10, 25)).toEqual({ live: { start: 25, end: 25 }, finished: { offset: 5, limit: 10 } });
  });

  it('counts at least one page', () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(21, 10)).toBe(3);
  });
});

describe('matchesText', () => {
  const t = { repo: 'org/Shop', tracker: 'github' as const, issueKey: '42', title: 'Add a Cart' };

  it('matches a part of the repository, the issue number, or the title, in any case', () => {
    expect(matchesText(t, 'shop')).toBe(true);
    expect(matchesText(t, 'shop#42')).toBe(true);
    expect(matchesText(t, '#4')).toBe(true);
    expect(matchesText(t, ' CART ')).toBe(true);
    expect(matchesText(t, '')).toBe(true);
    expect(matchesText(t, 'basket')).toBe(false);
  });

  it('matches the key of a Jira issue', () => {
    const jira = { repo: 'org/Shop', tracker: 'jira' as const, issueKey: 'PROJ-123', title: 'Add a Cart' };
    expect(matchesText(jira, 'proj-12')).toBe(true);
    expect(matchesText(jira, 'shop#')).toBe(false);
  });
});

describe('issueLabel', () => {
  const gh = { repo: 'org/Shop', tracker: 'github' as const, issueKey: '12' };
  const jira = { repo: 'org/Shop', tracker: 'jira' as const, issueKey: 'PROJ-123' };

  it('gives the repository and the number for GitHub, and the key for Jira', () => {
    expect(issueLabel(gh)).toBe('org/Shop#12');
    expect(issueLabel(gh, false)).toBe('#12');
    expect(issueLabel(jira)).toBe('PROJ-123');
    expect(issueLabel(jira, false)).toBe('PROJ-123');
  });
});

describe('boardLoader', () => {
  function setup() {
    const state = { liveRows: 0, tab: 'all' as FinishedQuery['group'], repo: null as string | null, q: '', page: 1 };
    const query = (): FinishedQuery => {
      const w = pageWindow(state.page, 25, state.liveRows).finished;
      return { group: state.tab, repo: state.repo, q: state.q, offset: w.offset, limit: w.limit };
    };
    const liveTasks = vi.fn(async () => {
      return [] as number[];
    });
    const finishedTasks = vi.fn(async (q: FinishedQuery) => q.limit);
    const setLive = vi.fn((rows: number[]) => void rows);
    const setFinished = vi.fn();
    const loader = boardLoader({ liveTasks, finishedTasks, query, setLive, setFinished });
    return { state, loader, liveTasks, finishedTasks, setFinished, setLive };
  }

  it('sends one live and one finished request when the live rows change the limit', async () => {
    const t = setup();
    t.setLive.mockImplementation(() => {
      t.state.liveRows = 1;
    });
    await t.loader.reload();
    await t.loader.queryChanged();
    expect(t.liveTasks).toHaveBeenCalledTimes(1);
    expect(t.finishedTasks).toHaveBeenCalledTimes(1);
    expect(t.finishedTasks).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, limit: 24 }));
  });

  it('sends one finished request for a change of the tab, the repository, the search, or the page', async () => {
    const t = setup();
    await t.loader.reload();
    const changes: (() => void)[] = [
      () => {
        t.state.tab = 'done';
      },
      () => {
        t.state.repo = 'a/b';
      },
      () => {
        t.state.q = 'x';
      },
      () => {
        t.state.page = 2;
      },
    ];
    for (const [i, change] of changes.entries()) {
      change();
      await t.loader.queryChanged();
      await t.loader.queryChanged();
      expect(t.finishedTasks).toHaveBeenCalledTimes(i + 2);
    }
    expect(t.liveTasks).toHaveBeenCalledTimes(1);
  });

  it('sends no finished request before the first live answer', async () => {
    const t = setup();
    t.state.tab = 'done';
    await t.loader.queryChanged();
    expect(t.finishedTasks).not.toHaveBeenCalled();
  });

  it('sets only the answer of the last request', async () => {
    const t = setup();
    await t.loader.reload();
    const resolvers: ((n: number) => void)[] = [];
    t.finishedTasks.mockImplementation(() => new Promise<number>((r) => resolvers.push(r)));
    t.state.tab = 'done';
    const first = t.loader.queryChanged();
    t.state.tab = 'cancelled';
    const second = t.loader.queryChanged();
    resolvers[1]?.(2);
    resolvers[0]?.(1);
    await Promise.all([first, second]);
    expect(t.setFinished).toHaveBeenLastCalledWith(2);
    expect(t.setFinished).not.toHaveBeenCalledWith(1);
  });

  it('sends one live and one finished request for each change event', async () => {
    const t = setup();
    await t.loader.reload();
    await t.loader.reload();
    expect(t.liveTasks).toHaveBeenCalledTimes(2);
    expect(t.finishedTasks).toHaveBeenCalledTimes(2);
  });
});

const task = (id: number, o: Partial<TaskDto> = {}): TaskDto =>
  ({
    id,
    kind: 'task',
    epicId: null,
    state: 'coding',
    repo: 'org/shop',
    tracker: 'github',
    issueKey: String(id),
    title: `Task ${id}`,
    updatedAt: '2026-01-01T00:00:00Z',
    ...o,
  }) as TaskDto;

const epic = task(1, { kind: 'epic', state: 'spec_review' });
const story = task(2, { kind: 'story', epicId: 1 });
const all: BoardFilter = { tab: 'all', repo: null, q: '' };
const ids = (rows: ReturnType<typeof liveRows>, open = true) => tableLines(rows, () => open).map((l) => l.t.id);

describe('the rows of the board', () => {
  it('counts an epic with its stories as one row, and adds the finished tasks of the tab', () => {
    const finished: FinishedTasksDto = { tasks: [], done: 3, cancelled: 2, total: 9 };
    const live = [epic, story, task(3)];
    expect(tabCount(live, finished, all)).toBe(7);
    expect(tabCount(live, finished, { ...all, tab: 'active' })).toBe(2);
    expect(tabCount(live, finished, { ...all, tab: 'done' })).toBe(3);
  });

  it('keeps a task that needs a person only in "Needs you"', () => {
    const live = [task(3, { state: 'spec_review' })];
    expect(ids(liveRows(live, all))).toEqual([]);
    expect(tasksOfGroup(live, 'attention').map((t) => t.id)).toEqual([3]);
  });

  it('keeps an epic that needs a person in the table while one of its stories matches', () => {
    expect(ids(liveRows([epic, story], { ...all, q: 'Task 2' }))).toEqual([1, 2]);
    expect(ids(liveRows([epic, story], { ...all, q: 'no match' }))).toEqual([]);
  });

  it('shows no story lines for a closed epic', () => {
    expect(ids(liveRows([epic, story], all), false)).toEqual([1]);
  });

  it('does not show a finished task that is also in the live list', () => {
    const done = task(3, { state: 'merged' });
    expect(ids(finishedRows([done], [done, task(4, { state: 'merged' })], all))).toEqual([4]);
  });
});

describe('the URL of the board', () => {
  it.each(['', 'nope', 'attention'])('reads the tab "%s" as "all"', (text) => {
    expect(parseTab(text)).toBe('all');
  });

  it.each(['', 'x', '0', '-2'])('reads the page "%s" as page 1', (text) => {
    expect(parsePage(text)).toBe(1);
  });
});

describe('reviewLink', () => {
  it.each([
    ['spec_review', 'task', '/tasks/5#spec', 'Review spec'],
    ['spec_review', 'epic', '/tasks/5#spec', 'Review plan'],
    ['epic_blocked', 'epic', '/tasks/5#epic', 'Decide'],
    ['needs_spec_change', 'task', '/tasks/5#problem', 'Decide'],
  ] as const)('links a %s %s to its decision', (state, kind, to, title) => {
    expect(reviewLink(task(5, { state, kind }))).toEqual({ to, title });
  });

  it('gives no link for a task that needs no decision', () => {
    expect(reviewLink(task(5, { state: 'failed' }))).toBeNull();
  });
});
