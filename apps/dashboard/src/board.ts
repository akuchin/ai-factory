export const BOARD_PAGE_SIZE = 25;

export function pageWindow(page: number, size: number, liveRows: number) {
  const start = (page - 1) * size;
  const end = start + size;
  return {
    live: { start: Math.min(start, liveRows), end: Math.min(end, liveRows) },
    finished: { offset: Math.max(0, start - liveRows), limit: Math.max(0, end - Math.max(start, liveRows)) },
  };
}

export const pageCount = (rows: number, size: number) => Math.max(1, Math.ceil(rows / size));

export interface FinishedQuery {
  group: 'all' | 'done' | 'cancelled';
  repo: string | null;
  q: string;
  offset: number;
  limit: number;
}

export function boardLoader<L, F>(deps: {
  liveTasks: () => Promise<L>;
  finishedTasks: (q: FinishedQuery) => Promise<F>;
  query: () => FinishedQuery;
  setLive: (live: L) => void;
  setFinished: (finished: F) => void;
}) {
  let lastKey = '';
  let liveLoaded = false;
  let request = 0;
  async function requestFinished() {
    const mine = ++request;
    const query = deps.query();
    lastKey = JSON.stringify(query);
    const answer = await deps.finishedTasks(query);
    if (mine === request) deps.setFinished(answer);
  }
  async function reload() {
    deps.setLive(await deps.liveTasks());
    liveLoaded = true;
    await requestFinished();
  }
  async function queryChanged() {
    if (!liveLoaded || JSON.stringify(deps.query()) === lastKey) return;
    await requestFinished();
  }
  return { reload, queryChanged };
}
