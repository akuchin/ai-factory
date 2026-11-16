import type {
  FlowReportDto,
  RepositoryDto,
  RunnerDto,
  SpecCommentDto,
  StreamMessage,
  TaskDetailDto,
  TaskDto,
  UiConfigDto,
} from '@ai-factory/shared';
import { onBeforeUnmount, onMounted } from 'vue';

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = method === 'POST';
  const res = await fetch(path, {
    method,
    headers: send ? { 'content-type': 'application/json' } : {},
    body: send ? JSON.stringify(body ?? {}) : undefined,
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((answer as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return answer as T;
}

export const api = {
  config: () => request<UiConfigDto>('GET', '/api/config'),
  tasks: () => request<TaskDto[]>('GET', '/api/tasks'),
  task: (id: number) => request<TaskDetailDto>('GET', `/api/tasks/${id}`),
  stop: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/stop`),
  retry: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/retry`),
  cancel: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/cancel`),
  addComment: (id: number, c: { version: number; blockId: string; body: string }) =>
    request<SpecCommentDto>('POST', `/api/tasks/${id}/comments`, c),
  removeComment: (id: number, commentId: number) =>
    request<{ ok: true }>('DELETE', `/api/tasks/${id}/comments/${commentId}`),
  resolveComment: (id: number, commentId: number) =>
    request<{ ok: true }>('POST', `/api/tasks/${id}/comments/${commentId}/resolve`),
  approveSpec: (id: number, version: number) =>
    request<{ ok: true }>('POST', `/api/tasks/${id}/spec/approve`, { version }),
  requestChanges: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/spec/request-changes`),
  resolveProblem: (id: number, action: 'change_spec' | 'continue', instruction?: string) =>
    request<{ ok: true }>('POST', `/api/tasks/${id}/problem/resolve`, { action, instruction }),
  runners: () => request<RunnerDto[]>('GET', '/api/runners'),
  repositories: () => request<RepositoryDto[]>('GET', '/api/repositories'),
  recheck: () => request<{ ok: true }>('POST', '/api/repositories/recheck'),
  flowReport: (q: { repo: string | null; from: string; to: string }) =>
    request<FlowReportDto>(
      'GET',
      `/api/reports/flow?${new URLSearchParams({ ...(q.repo ? { repo: q.repo } : {}), from: q.from, to: q.to })}`,
    ),
};

/** The browser reconnects the stream automatically. The callback then also runs. */
export function useChanges(types: StreamMessage['type'][], onChange: () => void) {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let opened = false;
  // Many changes come in a burst. One reload for each burst is enough.
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, 150);
  };
  onMounted(() => {
    onChange();
    source = new EventSource('/api/stream');
    source.onmessage = (e) => {
      const msg = JSON.parse(e.data) as StreamMessage;
      if (types.includes(msg.type)) schedule();
    };
    source.onopen = () => {
      if (opened) schedule();
      opened = true;
    };
  });
  onBeforeUnmount(() => {
    source?.close();
    if (timer) clearTimeout(timer);
  });
}

let configPromise: Promise<UiConfigDto> | null = null;
export const uiConfig = () =>
  (configPromise ??= api.config().catch((e) => {
    configPromise = null;
    throw e;
  }));
