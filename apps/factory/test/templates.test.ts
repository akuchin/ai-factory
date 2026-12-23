import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { readTemplate } from '../src/templates';

function openCallbackPage(hash: string, answer: { ok: boolean; body: object }) {
  const script = /<script>([\s\S]*)<\/script>/.exec(readTemplate('login-callback.html'))?.[1] ?? '';
  const message = { textContent: '', appendChild: () => {} };
  const steps: string[] = [];
  const requests: { url: string; body: unknown }[] = [];
  runInNewContext(script, {
    URLSearchParams,
    document: { getElementById: () => message, createElement: () => ({}) },
    location: {
      hash,
      pathname: '/api/auth/callback/kc',
      replace: (url: string) => void steps.push(`open ${url}`),
    },
    history: { replaceState: (_s: unknown, _t: string, url: string) => void steps.push(`address ${url}`) },
    fetch: async (url: string, init: { body: string }) => {
      steps.push('request');
      requests.push({ url, body: JSON.parse(init.body) });
      return { ok: answer.ok, json: async () => answer.body };
    },
  });
  return { message, steps, requests };
}

describe('the login callback page', () => {
  it('removes the token from the address, sends it to the token route, and opens the start page', async () => {
    const page = openCallbackPage('#id_token=tok&state=st', { ok: true, body: { returnTo: '/tasks/3' } });
    await vi.waitFor(() => expect(page.steps).toContain('open /tasks/3'));
    expect(page.steps).toEqual(['address /api/auth/callback/kc', 'request', 'open /tasks/3']);
    expect(page.requests).toEqual([{ url: '/api/auth/token/kc', body: { idToken: 'tok', state: 'st' } }]);
  });

  it('shows the error of the provider as text and sends nothing', () => {
    const page = openCallbackPage('#error=<b>denied</b>&id_token=tok&state=st', { ok: true, body: {} });
    expect(page.message.textContent).toContain('<b>denied</b>');
    expect(page.requests).toEqual([]);
  });

  it('shows the error of the factory and stays on the page', async () => {
    const page = openCallbackPage('#id_token=tok&state=st', { ok: false, body: { error: 'The state is wrong.' } });
    await vi.waitFor(() => expect(page.message.textContent).toContain('The state is wrong.'));
    expect(page.steps.some((s) => s.startsWith('open'))).toBe(false);
  });
});

describe('readTemplate', () => {
  it('names the folder when a template is missing', () => {
    expect(() => readTemplate('nope.md')).toThrow(/The factory file nope\.md is not in .*templates/);
  });
});
