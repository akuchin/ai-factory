import type { MeDto, SpecCommentDto, SpecQuestion, TaskDetailDto } from '@ai-factory/shared';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SpecReview from '../../src/components/SpecReview.vue';
import { button, click, findButton, person, serve, show, specVersion, taskDetail } from './app';

const session = vi.hoisted(() => ({ me: null as MeDto | null }));
vi.mock('../../src/composables/useMe', async () => {
  const { computed } = await import('vue');
  return { useMe: () => computed(() => session.me) };
});

const comment = (over: Partial<SpecCommentDto> = {}): SpecCommentDto => ({
  id: 1,
  version: 2,
  blockId: '',
  blockText: '',
  body: 'Use euro.',
  bodyOriginal: null,
  translated: true,
  lang: null,
  author: 'Ann',
  mine: false,
  state: 'open',
  reply: null,
  replyVersion: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const question: SpecQuestion = {
  id: 'q1',
  question: 'Which currency?',
  options: ['Euro', 'Pound'],
  recommended: 0,
};

const open = async (over: Partial<TaskDetailDto> = {}) => {
  const task = taskDetail({
    state: 'spec_review',
    specVersions: [specVersion(1), specVersion(2)],
    ...over,
  });
  const sent = serve({});
  await show(SpecReview, { task });
  expect(document.body.textContent).toContain('Text of version');
  return sent;
};

const input = async (el: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
  if (!el) throw new Error('No input.');
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
};

const pick = async (label: string) => {
  const found = [...document.querySelectorAll('label')].find((l) => l.textContent?.includes(label));
  if (!found) throw new Error(`No option ${label}.`);
  document.getElementById(found.htmlFor)?.click();
  await flushPromises();
};

const version = async (label: string) => {
  const tab = [...document.querySelectorAll<HTMLElement>('[role=tab]')].find((t) => t.textContent?.trim() === label);
  if (!tab) throw new Error(`No tab ${label}.`);
  tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await flushPromises();
};

beforeEach(() => {
  session.me = person('approver');
});

describe('the approval of a spec', () => {
  it('approves the last version', async () => {
    const sent = await open();
    await click('Approve v2');
    expect(sent).toEqual([{ method: 'POST', path: '/api/tasks/7/spec/approve', body: { version: 2 } }]);
  });

  it('approves with the repositories that the person chose', async () => {
    const choice = { always: false, hasBranch: false };
    const sent = await open({
      withSelection: 'spec',
      withChoices: [
        { path: 'api', repo: 'acme/api', ...choice },
        { path: 'web', repo: 'acme/web', ...choice },
      ],
    });
    document.querySelectorAll<HTMLInputElement>('input[type=checkbox]').item(1).click();
    await flushPromises();
    await click('Approve v2');
    expect(sent).toEqual([{ method: 'POST', path: '/api/tasks/7/spec/approve', body: { version: 2, repos: ['api'] } }]);
  });

  it('cannot approve an older version', async () => {
    await open();
    await version('v1');
    expect(document.body.textContent).toContain('Text of version 1');
    expect(findButton(/^Approve/)).toBeUndefined();
    expect(findButton(/^Request changes/)).toBeUndefined();
  });

  it.each(['spec_running', 'coding', 'merged'] as const)('cannot approve a task in %s', async (state) => {
    await open({ state });
    expect(findButton(/^Approve/)).toBeUndefined();
    expect(findButton(/^Request changes/)).toBeUndefined();
  });

  it('gives a viewer no approval and no request for changes, but permits a comment', async () => {
    session.me = person('viewer');
    const sent = await open({ comments: [comment()] });
    expect(findButton(/^Approve/)).toBeUndefined();
    expect(findButton(/^Request changes/)).toBeUndefined();
    await input(document.querySelector('textarea'), ' Use pounds. ');
    await click('Add comment');
    expect(sent).toEqual([
      { method: 'POST', path: '/api/tasks/7/comments', body: { version: 2, blockId: '', body: 'Use pounds.' } },
    ]);
  });
});

describe('the request for changes', () => {
  it('is not possible with no open comment', async () => {
    const sent = await open({ comments: [comment({ state: 'resolved' })] });
    expect(button('Request changes').disabled).toBe(true);
    await click('Request changes');
    expect(sent).toEqual([]);
  });

  it('sends the open comments of all versions', async () => {
    const sent = await open({ comments: [comment(), comment({ id: 2, version: 1 })] });
    await click('Request changes (2)');
    expect(sent).toEqual([{ method: 'POST', path: '/api/tasks/7/spec/request-changes', body: {} }]);
  });
});

describe('the answers to the questions', () => {
  const asked = { specVersions: [specVersion(1, { questions: [question] })] };
  const answered = (answer: object) => [
    { method: 'POST', path: '/api/tasks/7/spec/answers', body: { version: 1, answers: [answer] } },
  ];

  it('accepts the recommended options', async () => {
    const sent = await open(asked);
    await click('Accept the answers and approve v1');
    expect(sent).toEqual(answered({ questionId: 'q1', choice: 0 }));
  });

  it('sends a different option', async () => {
    const sent = await open(asked);
    await pick('Pound');
    await click('Send the answers');
    expect(sent).toEqual(answered({ questionId: 'q1', choice: 1 }));
  });

  it('sends an own answer only when it has text', async () => {
    const sent = await open(asked);
    await pick('My own answer');
    expect(button('Send the answers').disabled).toBe(true);
    await input(document.querySelector('textarea[placeholder="Your answer"]'), 'Yen');
    await click('Send the answers');
    expect(sent).toEqual(answered({ questionId: 'q1', choice: null, text: 'Yen' }));
  });

  it('takes no answer after the review', async () => {
    await open({ ...asked, state: 'coding' });
    expect(findButton(/answers/)).toBeUndefined();
  });
});
