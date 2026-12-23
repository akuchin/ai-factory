import type {
  AdminApiTokenDto,
  EnvironmentCheckReport,
  ApiTokenDto,
  AnswerQuestionsRequest,
  ApiTokenListDto,
  NewApiTokenDto,
  FinishedGroup,
  FinishedTasksDto,
  CandidateCheckDto,
  FlowReportDto,
  InstallationListDto,
  LabelResultDto,
  RepositoryExportDto,
  RepositoryImportDto,
  RepositoryPreviewDto,
  NewCommentRequest,
  MeDto,
  OkDto,
  RepositoryDto,
  ResolveAction,
  RunnerDto,
  AgentDto,
  SettingsFileDto,
  SettingsHistoryFileDto,
  SettingsHistoryItemDto,
  ToolLockDto,
  SettingsSchemaDto,
  SettingsReloadDto,
  SettingsSaveDto,
  SettingsCheckDto,
  SpecCommentDto,
  TranslateCommentRequest,
  TranslateCommentResponse,
  SpecTranslationDto,
  StreamMessage,
  TaskDetailDto,
  TaskDto,
  UiConfigDto,
  OnboardingReport,
} from '@ai-factory/shared';
import { onBeforeUnmount, onMounted } from 'vue';
import { goToLogin } from './auth';
import type { EpicAction } from './epic';
import { settingsStatus, type SettingsWrite } from './settings';

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = method !== 'GET';
  const res = await fetch(path, {
    method,
    headers: send ? { 'content-type': 'application/json' } : {},
    body: send ? JSON.stringify(body ?? {}) : undefined,
  });
  if (res.status === 401) {
    await goToLogin();
    throw new Error('Log in first.');
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((answer as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return answer as T;
}

async function settingsWrite<T>(method: string, path: string, body?: unknown): Promise<SettingsWrite<T>> {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (res.status === 401) {
    await goToLogin();
    throw new Error('Log in first.');
  }
  const answer = await res.json().catch(() => ({}));
  const kind = settingsStatus(res.status, answer);
  if (kind) return kind as SettingsWrite<T>;
  throw new Error((answer as { error?: string }).error ?? `${res.status} ${res.statusText}`);
}

export type PreviewRequest = { op: 'add' | 'replace'; items: object[] } | { op: 'remove'; items: string[] };
export interface BootstrapPr {
  number: number;
  url: string;
}
export interface BootstrapResult {
  created: boolean;
  pr: BootstrapPr;
}
export type EnvironmentBranch = 'default' | 'bootstrap';
const environmentCheckPath = (repo: string) =>
  `/api/repositories/${repo.split('/').map(encodeURIComponent).join('/')}/environment-check`;
const bootstrapPath = (repo: string) =>
  `/api/repositories/${repo.split('/').map(encodeURIComponent).join('/')}/bootstrap`;

export const api = {
  providers: () => request<{ id: string; name: string }[]>('GET', '/api/auth/providers'),
  me: () => request<MeDto>('GET', '/api/me'),
  logout: () => request<unknown>('POST', '/api/auth/logout'),
  config: () => request<UiConfigDto>('GET', '/api/config'),
  liveTasks: () => request<TaskDto[]>('GET', '/api/tasks/live'),
  finishedTasks: (q: { group: 'all' | FinishedGroup; repo: string | null; q: string; offset: number; limit: number }) =>
    request<FinishedTasksDto>(
      'GET',
      `/api/tasks/finished?${new URLSearchParams({
        group: q.group,
        ...(q.repo ? { repo: q.repo } : {}),
        ...(q.q.trim() ? { q: q.q.trim() } : {}),
        offset: String(q.offset),
        limit: String(q.limit),
      })}`,
    ),
  task: (id: number) => request<TaskDetailDto>('GET', `/api/tasks/${id}`),
  stop: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/stop`),
  retry: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/retry`),
  resolveConflicts: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/resolve-conflicts`),
  fixChecks: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/fix-checks`),
  cancel: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/cancel`),
  addComment: (id: number, c: NewCommentRequest) => request<SpecCommentDto>('POST', `/api/tasks/${id}/comments`, c),
  translateComment: (id: number, text: string, lang: string) =>
    request<TranslateCommentResponse>('POST', `/api/tasks/${id}/comments/translate`, {
      text,
      lang,
    } satisfies TranslateCommentRequest),
  removeComment: (id: number, commentId: number) => request<OkDto>('DELETE', `/api/tasks/${id}/comments/${commentId}`),
  resolveComment: (id: number, commentId: number) =>
    request<OkDto>('POST', `/api/tasks/${id}/comments/${commentId}/resolve`),
  approveSpec: (id: number, version: number, repos?: string[]) =>
    request<OkDto>('POST', `/api/tasks/${id}/spec/approve`, repos ? { version, repos } : { version }),
  answerQuestions: (id: number, body: AnswerQuestionsRequest) =>
    request<OkDto & { approved: boolean }>('POST', `/api/tasks/${id}/spec/answers`, body),
  specTranslation: (id: number, version: number, lang: string) =>
    request<SpecTranslationDto>('GET', `/api/tasks/${id}/spec/${version}/translation?lang=${lang}`),
  requestChanges: (id: number) => request<OkDto>('POST', `/api/tasks/${id}/spec/request-changes`),
  resolveProblem: (id: number, action: ResolveAction, instruction?: string) =>
    request<OkDto>('POST', `/api/tasks/${id}/problem/resolve`, { action, instruction }),
  epicAction: (id: number, action: EpicAction, o: { key?: string; instruction?: string } = {}) =>
    request<OkDto>('POST', `/api/tasks/${id}/epic/action`, { action, ...o }),
  runners: () => request<RunnerDto[]>('GET', '/api/runners'),
  agents: () => request<AgentDto[]>('GET', '/api/agents'),
  apiTokens: () => request<ApiTokenListDto>('GET', '/api/tokens'),
  createApiToken: (body: { name: string; days: number | null; repos: string[] }) =>
    request<NewApiTokenDto>('POST', '/api/tokens', body),
  regenerateApiToken: (id: string, body: { days: number | null; repos: string[] }) =>
    request<NewApiTokenDto>('POST', `/api/tokens/${id}/regenerate`, body),
  updateApiToken: (id: string, body: { name: string; repos: string[] }) =>
    request<ApiTokenDto>('PATCH', `/api/tokens/${id}`, body),
  deleteApiToken: (id: string) => request<OkDto>('DELETE', `/api/tokens/${id}`),
  adminApiTokens: (user: string, repo: string) =>
    request<AdminApiTokenDto[]>(
      'GET',
      `/api/admin/tokens?user=${encodeURIComponent(user)}&repo=${encodeURIComponent(repo)}`,
    ),
  repositories: () => request<RepositoryDto[]>('GET', '/api/repositories'),
  recheck: () => request<OkDto>('POST', '/api/repositories/recheck'),
  settings: () => request<SettingsFileDto>('GET', '/api/settings'),
  validateSettings: (text: string) => request<SettingsCheckDto>('POST', '/api/settings/validate', { text }),
  saveSettings: (text: string, hash: string) => settingsWrite<SettingsSaveDto>('PUT', '/api/settings', { text, hash }),
  reloadSettings: () => settingsWrite<SettingsReloadDto>('POST', '/api/settings/reload'),
  settingsSchema: () => request<SettingsSchemaDto>('GET', '/api/settings/schema'),
  toolLocks: () => request<ToolLockDto[]>('GET', '/api/tool-locks'),
  relockTool: (id: number) => request<ToolLockDto[]>('POST', `/api/tool-locks/${id}/relock`),
  relockFloating: () => request<ToolLockDto[]>('POST', '/api/tool-locks/relock-floating'),
  settingsHistory: () => request<SettingsHistoryItemDto[]>('GET', '/api/settings/history'),
  settingsHistoryFile: (name: string) =>
    request<SettingsHistoryFileDto>('GET', `/api/settings/history/${encodeURIComponent(name)}`),
  repositoryPreview: (body: PreviewRequest) =>
    request<RepositoryPreviewDto>('POST', '/api/settings/repositories/preview', body),
  installations: (app: string) =>
    request<InstallationListDto>('GET', `/api/settings/repositories/installations?app=${encodeURIComponent(app)}`),
  checkRepository: (item: object) => request<CandidateCheckDto>('POST', '/api/settings/repositories/check', { item }),
  createLabel: (item: object) => request<LabelResultDto>('POST', '/api/settings/repositories/label', { item }),
  exportRepositories: (mode: 'written' | 'resolved', repos?: string[]) =>
    request<RepositoryExportDto>('POST', '/api/settings/repositories/export', repos ? { repos, mode } : { mode }),
  importRepositories: (text: string) =>
    request<RepositoryImportDto>('POST', '/api/settings/repositories/import', { text }),
  bootstrap: (repo: string, item?: object) =>
    request<BootstrapResult>('POST', bootstrapPath(repo), item ? { item } : {}),
  startEnvironmentCheck: (repo: string, branch: EnvironmentBranch) =>
    request<EnvironmentCheckReport>('POST', environmentCheckPath(repo), { branch }),
  startOnboarding: (repo: string) => request<OnboardingReport>('POST', bootstrapPath(repo), { mode: 'agent' }),
  bootstrapPr: (repo: string) => request<{ pr: BootstrapPr | null }>('GET', bootstrapPath(repo)),
  flowReport: (q: { repo: string | null; from: string | null; to: string }) =>
    request<FlowReportDto>(
      'GET',
      `/api/reports/flow?${new URLSearchParams({ ...(q.repo ? { repo: q.repo } : {}), ...(q.from ? { from: q.from } : {}), to: q.to })}`,
    ),
};

export const checkSession = () =>
  api.me().then(
    () => {},
    () => {},
  );

export type ChangeSource = Pick<EventSource, 'onmessage' | 'onopen' | 'onerror' | 'readyState' | 'close'>;

export function changeStream(types: StreamMessage['type'][], onChange: () => void, open: () => ChangeSource) {
  let source: ChangeSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let opened = false;
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, 150);
  };
  const start = () => {
    onChange();
    source = open();
    source.onmessage = (e) => {
      const msg = JSON.parse(e.data) as StreamMessage;
      if (types.includes(msg.type)) schedule();
    };
    source.onopen = () => {
      if (opened) schedule();
      opened = true;
    };
    source.onerror = () => {
      if (source?.readyState === EventSource.CLOSED) void checkSession();
    };
  };
  const stop = () => {
    source?.close();
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return { start, stop };
}

export function useChanges(types: StreamMessage['type'][], onChange: () => void) {
  const stream = changeStream(types, onChange, () => new EventSource('/api/stream'));
  onMounted(stream.start);
  onBeforeUnmount(stream.stop);
}

let configPromise: Promise<UiConfigDto> | null = null;
export const uiConfig = () =>
  (configPromise ??= api.config().catch((e) => {
    configPromise = null;
    throw e;
  }));
