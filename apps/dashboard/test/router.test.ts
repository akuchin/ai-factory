import { createMemoryHistory } from 'vue-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRouter } from '../src/router';

vi.mock('../src/views/BoardView.vue', () => ({ default: {} }));
vi.mock('../src/views/TaskView.vue', () => ({ default: {} }));
vi.mock('../src/views/RunnersView.vue', () => ({ default: {} }));
vi.mock('../src/views/RepositoriesView.vue', () => ({ default: {} }));
vi.mock('../src/views/LoginView.vue', () => ({ default: {} }));
vi.mock('../src/views/ReportsView.vue', () => ({ default: {} }));
vi.mock('../src/views/ProfileView.vue', () => ({ default: {} }));
vi.mock('../src/views/SettingsView.vue', () => ({ default: {} }));
vi.mock('../src/views/ToolsView.vue', () => ({ default: {} }));
vi.mock('../src/views/TokensView.vue', () => ({ default: {} }));

const open = async (path: string) => {
  const router = createAppRouter(createMemoryHistory());
  await router.push(path);
  return router;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('router', () => {
  it('opens only the login page with no login', () => {
    const pages = createAppRouter(createMemoryHistory())
      .getRoutes()
      .filter((r) => r.meta.public)
      .map((r) => r.path);
    expect(pages).toEqual(['/login']);
  });

  it.each([
    ['oidc', '/tokens'],
    ['none', '/'],
  ])('in the mode %s, /tokens opens %s', async (mode, path) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ mode, user: null, admin: false, repos: {} }) })),
    );
    expect((await open('/tokens')).currentRoute.value.path).toBe(path);
  });

  it('gives the task page the task ID as a number', async () => {
    const route = (await open('/tasks/12')).currentRoute.value;
    const props = route.matched[0]?.props.default;
    expect(typeof props === 'function' && props(route)).toEqual({ id: 12 });
  });
});
