import { flushPromises } from '@vue/test-utils';
import type { Component } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import EditDialog from '../../src/components/tokens/EditDialog.vue';
import RegenerateDialog from '../../src/components/tokens/RegenerateDialog.vue';
import RemovedReposAlert from '../../src/components/tokens/RemovedReposAlert.vue';
import { button, click, serve, show } from './app';

interface Dialog {
  title: string;
  component: Component;
  confirm: string;
  request: (repos: string[]) => { method: string; path: string; body: unknown };
}

const dialogs: Dialog[] = [
  {
    title: 'Edit',
    component: EditDialog,
    confirm: 'Save',
    request: (repos) => ({ method: 'PATCH', path: '/api/tokens/t1', body: { name: 'ci', repos } }),
  },
  {
    title: 'Regenerate',
    component: RegenerateDialog,
    confirm: 'Regenerate',
    request: (repos) => ({ method: 'POST', path: '/api/tokens/t1/regenerate', body: { days: 14, repos } }),
  },
];

async function open(dialog: Dialog, repos: string[], available: string[]) {
  const sent = serve({});
  const onClose = vi.fn();
  const { wrapper } = await show(dialog.component, {
    id: 't1',
    name: 'ci',
    dayChoices: [14, 60],
    neverExpires: false,
    repos,
    options: available.map((repo) => ({ repo })),
    onClose,
  });
  const warning = () => wrapper.findComponent(RemovedReposAlert).text();
  return { sent, onClose, warning };
}

async function select(repo: string) {
  document.querySelector<HTMLButtonElement>('[role=dialog] button[aria-haspopup=listbox]')?.click();
  await flushPromises();
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (el) => el.textContent?.trim() === repo,
  );
  if (!option) throw new Error(`No option ${repo}`);
  option.click();
  await flushPromises();
}

describe.each(dialogs)('the $title dialog of an API token', (dialog) => {
  it('sends only the repositories that are available, and names the others', async () => {
    const { sent, warning } = await open(dialog, ['example/a', 'example/b'], ['example/a', 'example/c']);
    expect(warning()).toContain('example/b');
    expect(warning()).not.toContain('example/a');
    await click(dialog.confirm);
    expect(sent).toEqual([dialog.request(['example/a'])]);
  });

  it('shows no warning when all repositories are available', async () => {
    const { warning } = await open(dialog, ['example/a'], ['example/a', 'example/c']);
    expect(warning()).toBe('');
  });

  it('waits for a selection when no repository of the token is available', async () => {
    const { sent, warning } = await open(dialog, ['example/a', 'example/b'], ['example/c']);
    expect(warning()).toContain('example/a');
    expect(warning()).toContain('example/b');
    expect(button(dialog.confirm).disabled).toBe(true);
    await select('example/c');
    expect(button(dialog.confirm).disabled).toBe(false);
    await click(dialog.confirm);
    expect(sent).toEqual([dialog.request(['example/c'])]);
  });

  it('sends nothing on Cancel', async () => {
    const { sent, onClose } = await open(dialog, ['example/a', 'example/b'], ['example/a']);
    await click('Cancel');
    expect(onClose).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
  });
});
