import type {
  RepositoryDto,
  RunnerDto,
  StreamMessage,
  TaskDetailDto,
  TaskDto,
  UiConfigDto,
} from '@ai-factory/shared';
import { onBeforeUnmount, onMounted } from 'vue';

async function request<T>(method: string, path: string): Promise<T> {
  const res = await fetch(path, { method, headers: method === 'POST' ? { 'content-type': 'application/json' } : {}, body: method === 'POST' ? '{}' : undefined });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

export const api = {
  config: () => request<UiConfigDto>('GET', '/api/config'),
  tasks: () => request<TaskDto[]>('GET', '/api/tasks'),
  task: (id: number) => request<TaskDetailDto>('GET', `/api/tasks/${id}`),
  stop: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/stop`),
  retry: (id: number) => request<{ ok: true }>('POST', `/api/tasks/${id}/retry`),
  runners: () => request<RunnerDto[]>('GET', '/api/runners'),
  repositories: () => request<RepositoryDto[]>('GET', '/api/repositories'),
  recheck: () => request<{ ok: true }>('POST', '/api/repositories/recheck'),
};

/**
 * Calls the callback for each change on the board stream.
 * The browser reconnects the stream automatically. The callback then also runs.
 */
export function useChanges(types: StreamMessage['type'][], onChange: () => void) {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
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
    source.onopen = schedule;
  });
  onBeforeUnmount(() => {
    source?.close();
    if (timer) clearTimeout(timer);
  });
}

let configPromise: Promise<UiConfigDto> | null = null;
export const uiConfig = () => (configPromise ??= api.config());
