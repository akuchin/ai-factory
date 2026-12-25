import type { FinishedTasksDto, TaskDto } from '@ai-factory/shared';
import { computed, ref, watch } from 'vue';
import { api, useChanges } from '../api';
import {
  BOARD_PAGE_SIZE,
  BOARD_TABS,
  type BoardFilter,
  boardLoader,
  finishedCount,
  finishedRows,
  liveRows,
  pageCount,
  pageWindow,
  tabCount,
  tableLines,
  tasksOfGroup,
} from '../board';
import { useAsyncAction } from './useAsyncAction';
import type { useBoardFilters } from './useBoardFilters';

export function useBoardRows(
  filters: ReturnType<typeof useBoardFilters>,
  isOpen: (epic: TaskDto, all: TaskDto[]) => boolean,
) {
  const { tab, repo, search, page, setPage } = filters;
  const live = ref<TaskDto[]>([]);
  const finished = ref<FinishedTasksDto>({ tasks: [], done: 0, cancelled: 0, total: 0 });
  const { busy, error, run, load } = useAsyncAction({ revision: () => live.value });

  const filter = computed<BoardFilter>(() => ({ tab: tab.value, repo: repo.value, q: search.value }));
  const attention = computed(() => tasksOfGroup(live.value, 'attention'));
  const active = computed(() => tasksOfGroup(live.value, 'active'));
  const queued = computed(() => active.value.filter((t) => t.state === 'queued').length);
  const running = computed(() => active.value.filter((t) => t.activeRunStartedAt).length);

  const liveShown = computed(() => liveRows(live.value, filter.value));
  const tabs = computed(() =>
    BOARD_TABS.map((t) => ({
      ...t,
      badge: {
        label: String(tabCount(live.value, finished.value, { ...filter.value, tab: t.value })),
        color: 'neutral' as const,
        variant: 'soft' as const,
      },
    })),
  );

  const rowCount = computed(() => liveShown.value.length + finishedCount(finished.value, tab.value));
  const pageModel = computed({ get: () => page.value, set: setPage });
  const pageRows = computed(() => pageWindow(page.value, BOARD_PAGE_SIZE, liveShown.value.length));

  const loader = boardLoader({
    liveTasks: () => api.liveTasks(),
    finishedTasks: (q) => api.finishedTasks(q),
    query: () => {
      const f = tab.value;
      const w = pageRows.value.finished;
      return {
        group: f === 'all' || f === 'active' ? 'all' : f,
        repo: repo.value,
        q: search.value,
        offset: w.offset,
        limit: f === 'active' ? 0 : w.limit,
      };
    },
    setLive: (rows) => (live.value = rows),
    setFinished: (answer) => (finished.value = answer),
  });
  useChanges(['tasks'], () => load(loader.reload));
  watch(
    () => [tab.value, repo.value, search.value, pageRows.value.finished.offset, pageRows.value.finished.limit],
    () => void load(loader.queryChanged),
  );
  watch(rowCount, (n) => {
    if (page.value > pageCount(n, BOARD_PAGE_SIZE)) pageModel.value = pageCount(n, BOARD_PAGE_SIZE);
  });

  const tableRows = computed(() =>
    tableLines(
      [
        ...liveShown.value.slice(pageRows.value.live.start, pageRows.value.live.end),
        ...finishedRows(live.value, finished.value.tasks, filter.value),
      ],
      isOpen,
    ),
  );

  return { finished, attention, queued, running, tabs, rowCount, pageModel, tableRows, busy, error, run };
}
