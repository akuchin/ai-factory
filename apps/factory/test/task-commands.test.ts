import type { TaskState } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { createTaskCommands, type TaskCommandsDeps } from '../src/commands/task-commands';
import type { SignalResult } from '../src/commands/workflow-signals';
import { fakeWorkflowSignals, notSent } from './helpers/workflow-signals';
import { defaultPipeline } from './helpers/defaults';
import { specVersionRow, taskRow } from './helpers/typed-fakes';

function setup(
  o: {
    latest?: number;
    questions?: boolean;
    comments?: number;
    specChanges?: number;
    signal?: () => Promise<SignalResult>;
  } = {},
) {
  const { signals, sent } = fakeWorkflowSignals(o.signal);
  const saved: unknown[] = [];
  const spec = specVersionRow({
    version: o.latest ?? 2,
    questions: o.questions ? [{ id: 'q1', text: 'Q?', options: ['a', 'b'], recommended: 0 }] : [],
  } as never);
  const store = {
    spec: {
      latestSpec: async () => spec,
      getSpecVersion: async () => spec,
      saveAnswers: async (...a: unknown[]) => {
        saved.push(a);
      },
    },
    comments: {
      addComment: async (c: unknown) => {
        saved.push(c);
        return undefined as never;
      },
      openComments: async () => Array.from({ length: o.comments ?? 0 }, () => ({})) as never,
    },
    tasks: {
      getTaskExtra: async () => ({ pipeline: defaultPipeline('simulated'), specChanges: o.specChanges ?? 0 }) as never,
    },
  };
  const holder = { current: () => ({ repositories: [] }) as never };
  const commands = createTaskCommands({ store: store as never as TaskCommandsDeps['store'], signals, holder });
  return { commands, sent, saved };
}

const t = (state: TaskState, o = {}) => taskRow({ state, ...o });
const conflict = (error: string) => ({ ok: false, kind: 'conflict', error });

describe('resolveConflicts', () => {
  it('R12: sends the signal of a person only for a usual task or an epic in pr_ready with a mark', async () => {
    const s = setup();
    const ok = { kind: 'task', prConflictBase: 'main' };
    expect(await s.commands.resolveConflicts(t('coding', ok))).toMatchObject({ kind: 'conflict' });
    expect(await s.commands.resolveConflicts(t('pr_ready', { ...ok, prConflictBase: null }))).toMatchObject({
      kind: 'conflict',
    });
    expect(await s.commands.resolveConflicts(t('pr_ready', { ...ok, kind: 'story' }))).toMatchObject({
      kind: 'conflict',
    });
    expect(s.sent).toEqual([]);
    expect(await s.commands.resolveConflicts(t('pr_ready', ok))).toEqual({ ok: true });
    expect(s.sent).toEqual([{ name: 'resolveConflict', workflowId: expect.any(String), arg: { source: 'person' } }]);
    expect(await s.commands.resolveConflicts(t('pr_ready', { ...ok, kind: 'epic' }))).toEqual({ ok: true });
  });
});

describe('fixChecks', () => {
  it('sends the signal only for a usual task or an epic in pr_ready with the failed-check mark', async () => {
    const s = setup();
    const ok = { kind: 'task', prChecksFailed: ['build'] };
    expect(await s.commands.fixChecks(t('coding', ok))).toMatchObject({ kind: 'conflict' });
    expect(await s.commands.fixChecks(t('pr_checks', ok))).toMatchObject({ kind: 'conflict' });
    expect(await s.commands.fixChecks(t('pr_ready', { ...ok, prChecksFailed: null }))).toMatchObject({
      kind: 'conflict',
    });
    expect(await s.commands.fixChecks(t('pr_ready', { ...ok, kind: 'story' }))).toMatchObject({ kind: 'conflict' });
    expect(s.sent).toEqual([]);
    expect(await s.commands.fixChecks(t('pr_ready', ok))).toEqual({ ok: true });
    expect(s.sent.map((x) => x.name)).toEqual(['fixChecks']);
    expect(await s.commands.fixChecks(t('pr_ready', { ...ok, kind: 'epic' }))).toEqual({ ok: true });
  });
});

describe('stop, retry, cancel', () => {
  it('send the signal in an allowed state', async () => {
    const s = setup();
    expect(await s.commands.stop(t('coding'))).toEqual({ ok: true });
    expect(await s.commands.retry(t('failed'))).toEqual({ ok: true });
    expect(await s.commands.cancel(t('queued'))).toEqual({ ok: true });
    expect(s.sent.map((x) => x.name)).toEqual(['stop', 'retry', 'cancel']);
  });

  it('return conflict in a wrong state and send nothing', async () => {
    const s = setup();
    expect(await s.commands.stop(t('merged'))).toEqual(conflict('A task in the state "merged" cannot stop.'));
    expect(await s.commands.retry(t('queued'))).toEqual(conflict('A task in the state "queued" cannot retry.'));
    expect(await s.commands.cancel(t('merged'))).toEqual(conflict('A task in the state "merged" cannot be cancelled.'));
    expect(s.sent).toEqual([]);
  });
});

describe('approveSpec', () => {
  it('sends the version and the user for the last version', async () => {
    const s = setup();
    const user = { providerId: 'p', sub: 's', name: 'N' } as never;
    expect(await s.commands.approveSpec(t('spec_review'), { version: 2 }, { user })).toEqual({ ok: true });
    expect(s.sent).toEqual([{ name: 'approveSpec', workflowId: expect.any(String), arg: { version: 2, user } }]);
  });

  it('returns conflict for another version and for a wrong state', async () => {
    const s = setup();
    expect(await s.commands.approveSpec(t('spec_review'), { version: 1 }, {})).toEqual(
      conflict('Only the last version (v2) can be approved. Reload the page.'),
    );
    expect(await s.commands.approveSpec(t('coding'), { version: 2 }, {})).toEqual(
      conflict('The spec does not wait for a review.'),
    );
    expect(s.sent).toEqual([]);
  });
});

describe('answerQuestions', () => {
  const author = { author: 'me' };
  const recommended = { version: 2, answers: [{ questionId: 'q1', choice: 0 }] };

  it('saves and approves when all answers are recommended', async () => {
    const s = setup({ questions: true });
    expect(await s.commands.answerQuestions(t('spec_review'), recommended, author, {})).toEqual({
      ok: true,
      approved: true,
    });
    expect(s.saved.length).toBe(1);
    expect(s.sent).toEqual([{ name: 'approveSpec', workflowId: expect.any(String), arg: { version: 2 } }]);
  });

  it('requests changes for another answer, and for an open comment', async () => {
    const s = setup({ questions: true });
    const other = { version: 2, answers: [{ questionId: 'q1', choice: 1 }] };
    expect(await s.commands.answerQuestions(t('spec_review'), other, author, {})).toEqual({
      ok: true,
      approved: false,
    });
    const c = setup({ questions: true, comments: 1 });
    expect(await c.commands.answerQuestions(t('spec_review'), recommended, author, {})).toEqual({
      ok: true,
      approved: false,
    });
    expect(s.sent.map((x) => x.name)).toEqual(['requestChanges']);
    expect(c.sent.map((x) => x.name)).toEqual(['requestChanges']);
  });

  it('returns an error and saves nothing for a wrong state or a wrong answer', async () => {
    const s = setup({ questions: true });
    expect(await s.commands.answerQuestions(t('coding'), recommended, author, {})).toMatchObject({ kind: 'conflict' });
    expect(
      await s.commands.answerQuestions(
        t('spec_review'),
        { version: 2, answers: [{ questionId: 'x', choice: 0 }] },
        author,
        {},
      ),
    ).toEqual({ ok: false, kind: 'bad_input', error: 'The question "x" does not exist.' });
    expect(await s.commands.answerQuestions(t('spec_review'), { version: 1, answers: [] }, author, {})).toMatchObject({
      kind: 'conflict',
    });
    expect(s.saved).toEqual([]);
    expect(s.sent).toEqual([]);
  });
});

describe('requestChanges', () => {
  it('sends the signal with an open comment', async () => {
    const s = setup({ comments: 1 });
    expect(await s.commands.requestChanges(t('spec_review'))).toEqual({ ok: true });
    expect(s.sent).toEqual([{ name: 'requestChanges', workflowId: expect.any(String), arg: undefined }]);
  });

  it('returns conflict with no comment and in a wrong state', async () => {
    const s = setup();
    expect(await s.commands.requestChanges(t('spec_review'))).toEqual(conflict('Add one or more comments first.'));
    expect(await s.commands.requestChanges(t('coding'))).toEqual(conflict('The spec does not wait for a review.'));
    expect(s.sent).toEqual([]);
  });
});

describe('epicAction', () => {
  const epic = (state: TaskState) => t(state, { kind: 'epic' });

  it('sends skip with a key and trims a replan instruction', async () => {
    const s = setup();
    await s.commands.epicAction(epic('epic_blocked'), { action: 'skip', key: 'a' });
    await s.commands.epicAction(epic('stories_running'), { action: 'replan', instruction: ' go ' });
    expect(s.sent).toEqual([
      { name: 'epicAction', workflowId: expect.any(String), arg: { action: 'skip', key: 'a' } },
      { name: 'epicAction', workflowId: expect.any(String), arg: { action: 'replan', instruction: 'go' } },
    ]);
  });

  it('returns bad_input with no key', async () => {
    const s = setup();
    expect(await s.commands.epicAction(epic('epic_blocked'), { action: 'skip' })).toEqual({
      ok: false,
      kind: 'bad_input',
      error: 'Give the key of the story.',
    });
    expect(s.sent).toEqual([]);
  });

  it('returns conflict for a non-epic task and for a wrong state', async () => {
    const s = setup();
    expect(await s.commands.epicAction(t('epic_blocked'), { action: 'retry_sync' })).toEqual(
      conflict('The task is not an epic.'),
    );
    expect(await s.commands.epicAction(epic('merged'), { action: 'retry_sync' })).toMatchObject({ kind: 'conflict' });
    expect(s.sent).toEqual([]);
  });
});

describe('resolveProblem', () => {
  it('sends continue with a trimmed instruction', async () => {
    const s = setup();
    await s.commands.resolveProblem(t('needs_spec_change'), { action: 'continue', instruction: ' go on ' });
    expect(s.sent).toEqual([
      { name: 'resolveProblem', workflowId: expect.any(String), arg: { action: 'continue', instruction: 'go on' } },
    ]);
  });

  it('returns bad_input for continue with no instruction', async () => {
    const s = setup();
    expect(await s.commands.resolveProblem(t('needs_spec_change'), { action: 'continue' })).toEqual({
      ok: false,
      kind: 'bad_input',
      error: 'Write the instruction for the agent.',
    });
    expect(s.sent).toEqual([]);
  });

  it('returns conflict for change_spec at the limit and for a wrong state', async () => {
    const limit = defaultPipeline('simulated').maxSpecChanges;
    const s = setup({ specChanges: limit });
    expect(await s.commands.resolveProblem(t('needs_spec_change'), { action: 'change_spec' })).toEqual(
      conflict(`The spec changed ${limit} times. The limit is ${limit}.`),
    );
    expect(await s.commands.resolveProblem(t('coding'), { action: 'change_spec' })).toEqual(
      conflict('The task does not wait for a decision.'),
    );
    expect(s.sent).toEqual([]);
  });
});

describe('precheck', () => {
  it('returns the state error or null', () => {
    const { commands } = setup();
    expect(commands.precheck('approveSpec', t('coding'))).toMatchObject({ kind: 'conflict' });
    expect(commands.precheck('approveSpec', t('spec_review'))).toBeNull();
    expect(commands.precheck('answerQuestions', t('spec_review'))).toBeNull();
    expect(commands.precheck('resolveProblem', t('needs_spec_change'))).toBeNull();
    expect(commands.precheck('resolveProblem', t('coding'))).toMatchObject({ kind: 'conflict' });
    expect(commands.precheck('epicAction', t('epic_blocked'))).toMatchObject({ error: 'The task is not an epic.' });
    expect(commands.precheck('epicAction', t('stories_running', { kind: 'epic' }))).toBeNull();
  });
});

describe('a command to a task with no running workflow', () => {
  const user = { author: 'Lena' };
  const answers = { version: 2, answers: [{ questionId: 'q1', choice: 0 }] };
  type Commands = ReturnType<typeof setup>['commands'];
  const pr = { prConflictBase: 'main', prChecksFailed: ['build'] };

  it.each<[string, (c: Commands) => Promise<unknown>]>([
    ['stop', (c) => c.stop(t('coding'))],
    ['retry', (c) => c.retry(t('failed'))],
    ['cancel', (c) => c.cancel(t('queued'))],
    ['resolveConflicts', (c) => c.resolveConflicts(t('pr_ready', pr))],
    ['fixChecks', (c) => c.fixChecks(t('pr_ready', pr))],
    ['approveSpec', (c) => c.approveSpec(t('spec_review'), { version: 2 }, {})],
    ['answerQuestions', (c) => c.answerQuestions(t('spec_review'), answers, user, {})],
    ['requestChanges', (c) => c.requestChanges(t('spec_review'))],
    ['epicAction', (c) => c.epicAction(t('epic_blocked', { kind: 'epic' }), { action: 'retry' as never })],
    ['resolveProblem', (c) => c.resolveProblem(t('needs_spec_change'), { action: 'change_spec' })],
  ])('%s rejects with the error of the signal', async (_name, command) => {
    const { commands } = setup({ signal: notSent, comments: 1, questions: true });
    await expect(command(commands)).rejects.toThrow('workflow not found');
  });
});
