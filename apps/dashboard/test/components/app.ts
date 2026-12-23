import uiPlugin from '@nuxt/ui/vue-plugin';
import UApp from '@nuxt/ui/components/App.vue';
import type { MeDto, ProfileDto, SpecVersionDto, TaskDetailDto } from '@ai-factory/shared';
import { flushPromises, mount } from '@vue/test-utils';
import { type Component, h } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { vi } from 'vitest';

export const REPO = 'acme/app';

export const person = (role: 'viewer' | 'approver', admin = false): MeDto => ({
  mode: 'oidc',
  user: { providerId: 'kc', name: 'Ann', email: null },
  admin,
  repos: { [REPO]: role },
});

export const profile = (over: Partial<ProfileDto> = {}): ProfileDto => ({
  email: 'ann@example.com',
  defaultEmail: null,
  repos: [],
  viewableRepos: [REPO],
  emailEnabled: true,
  ...over,
});

export const specVersion = (version: number, over: Partial<SpecVersionDto> = {}): SpecVersionDto => ({
  version,
  content: `Text of version ${version}\n`,
  baseSha: null,
  runId: 'r1',
  createdAt: '2026-01-01T00:00:00.000Z',
  mermaidErrors: [],
  questions: [],
  answers: [],
  plan: null,
  repos: null,
  ...over,
});

export const taskDetail = (over: Partial<TaskDetailDto> = {}): TaskDetailDto => ({
  id: 7,
  kind: 'task',
  epicId: null,
  storyKey: '',
  storyPlan: null,
  repo: REPO,
  tracker: 'github',
  issueKey: '42',
  issueNumber: 42,
  title: 'Add a cart',
  issueUrl: 'https://github.com/acme/app/issues/42',
  workflowId: 'wf-7',
  state: 'coding',
  step: 'code',
  stepState: null,
  round: 0,
  note: null,
  error: null,
  labelPresent: true,
  costUsd: 0,
  totalCostUsd: 0,
  runMs: 0,
  inputTokens: 0,
  outputTokens: 0,
  activeRunId: null,
  activeRunStartedAt: null,
  activeRunWaitingFor: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: null,
  branch: null,
  targetBranch: null,
  headSha: null,
  prNumber: null,
  prUrl: null,
  prRepo: null,
  withPrs: [],
  statusLabel: null,
  labeledAt: null,
  prMergedAt: null,
  prClosedAt: null,
  prRound: 0,
  prConflictBase: null,
  prChecksFailed: null,
  attention: null,
  withRepos: [],
  runs: [],
  checkpointVersion: 0,
  spec: null,
  specVersions: [],
  comments: [],
  translationLangs: [],
  problems: [],
  pipeline: null,
  specChanges: 0,
  withSelection: 'all',
  withChoices: [],
  selectedRepos: null,
  approvedSpec: null,
  prReviews: [],
  prRounds: [],
  epic: null,
  story: null,
  history: [],
  ...over,
});

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

export function serve(answers: Record<string, unknown>) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: { method: string; body?: string }) => {
      const key = `${init.method} ${path}`;
      if (init.method !== 'GET') sent.push({ method: init.method, path, body: JSON.parse(init.body ?? '{}') });
      const known = key in answers || init.method !== 'GET';
      return {
        ok: known,
        status: known ? 200 : 404,
        statusText: key,
        json: async () => structuredClone(answers[key] ?? {}),
      };
    }),
  );
  return sent;
}

export async function show(component: Component, props: Record<string, unknown>) {
  const page = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:rest(.*)*', component: page }],
  });
  await router.push('/start');
  const wrapper = mount(UApp, {
    attachTo: document.body,
    slots: { default: () => h(component, props) },
    global: { plugins: [router, uiPlugin] },
  });
  await flushPromises();
  return { router, wrapper };
}

const nameOf = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();

export const findButton = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    typeof name === 'string' ? nameOf(b) === name : name.test(nameOf(b)),
  );

export function button(name: string | RegExp): HTMLButtonElement {
  const found = findButton(name);
  if (!found) throw new Error(`No button ${name}. Buttons: ${[...document.querySelectorAll('button')].map(nameOf)}`);
  return found;
}

export async function click(name: string | RegExp) {
  button(name).click();
  await flushPromises();
}
