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
