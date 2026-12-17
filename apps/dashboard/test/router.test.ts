import { createMemoryHistory } from 'vue-router';
import { describe, expect, it, vi } from 'vitest';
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

describe('router', () => {
  it('has meta.public set on /login when isReady resolves', async () => {
    const router = createAppRouter(createMemoryHistory());
    router.push('/login');
    await router.isReady();
    expect(router.currentRoute.value.meta.public).toBe(true);
  });

  it('has no public meta on other pages', async () => {
    const router = createAppRouter(createMemoryHistory());
    router.push('/runners');
    await router.isReady();
    expect(router.currentRoute.value.meta.public).toBeUndefined();
  });

  it('has /profile with the title', async () => {
    const router = createAppRouter(createMemoryHistory());
    router.push('/profile');
    await router.isReady();
    expect(router.currentRoute.value.meta.title).toBe('Profile');
  });

  it('has /settings with the title and no public meta', async () => {
    const router = createAppRouter(createMemoryHistory());
    router.push('/settings');
    await router.isReady();
    expect(router.currentRoute.value.meta.title).toBe('Settings');
    expect(router.currentRoute.value.meta.public).toBeUndefined();
  });
});

describe('settings tabs', () => {
  it('has /settings/tools with the title and no public meta', async () => {
    const router = createAppRouter(createMemoryHistory());
    router.push('/settings/tools');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/settings/tools');
    expect(router.currentRoute.value.meta.title).toBe('Settings');
    expect(router.currentRoute.value.meta.public).toBeUndefined();
  });
});
