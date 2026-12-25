import { randomUUID } from 'node:crypto';
import { ATTENTION_TITLES, type StreamMessage } from '@ai-factory/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { githubIssueRef, type Task } from '../src/domain/task';
import { attentionEmail } from '../src/notifications/email';
import type { Mail, MailSender } from '../src/notifications/mail-sender';
import { Notifier } from '../src/notifications/notifier';
import { NO_POSTGRES, usePostgres } from './helpers/postgres';

const db = usePostgres();
const REPO = 'org/a';
const PUBLIC = 'http://factory.test';
let nextIssue = 1;

class FakeSender implements MailSender {
  sent: Mail[] = [];
  failFor = new Set<string>();
  gate: Promise<void> | null = null;
  async send(mail: Mail) {
    if (this.failFor.has(mail.to)) throw new Error(`rejected ${mail.to} with a bad password`);
    this.sent.push(mail);
    await this.gate;
  }
  to() {
    return this.sent.map((m) => m.to).sort();
  }
}

const repositories = [{ repo: REPO, access: { viewers: ['viewer'], approvers: ['approver'] } }];
const configWith = (email: boolean, authProviders: { id: string }[] = [{ id: 'kc' }]) =>
  ({
    publicUrl: PUBLIC,
    admins: ['admin'],
    repositories,
    authProviders,
    ...(email
      ? { notifications: { email: { from: 'factory@example.com', smtp: { host: 'h', port: 587, secure: false } } } }
      : {}),
  }) as unknown as Config;

const newTask = async (title = 'Add a button') => {
  const number = nextIssue++;
  return db.store.tasks.ensureTask(
    REPO,
    githubIssueRef(number, title, `https://github.com/${REPO}/issues/${number}`),
    `wf-${number}`,
    'task',
    'factory',
  );
};
const setState = (taskId: number, state: string, extra: { error?: string; note?: string } = {}) =>
  db.store.tasks.setTaskState(taskId, { state: state as 'failed', step: null, round: 0, final: false, ...extra });
const startRun = async (taskId: number) => {
  const id = randomUUID();
  await db.store.runs.startRun({
    id,
    taskId,
    step: 'spec',
    role: 'spec',
    kind: 'agent',
    round: 0,
    prRound: 0,
    attempt: 1,
    agent: 'simulated',
    modelTier: 'base',
    model: null,
    issueSnapshot: { title: 'x' },
    logPath: `/tmp/${id}.jsonl`,
  });
  return id;
};
const subscribe = (sub: string, roles: string[], email: string | null, providerId = 'kc') =>
  db.store.profiles.save({ providerId, sub }, { userName: sub, email, roles, repos: [REPO] }).then(() => undefined);

describe.skipIf(!db.available)(db.available ? 'Notifier on PostgreSQL' : NO_POSTGRES, () => {
  let sender: FakeSender;
  let holder: ConfigHolder;
  const notifier = () => new Notifier({ holder, store: db.store, sender });

  beforeEach(async () => {
    sender = new FakeSender();
    holder = new ConfigHolder(configWith(true));
    await db.pool.query('delete from profiles');
    await db.pool.query("update tasks set state = 'coding'");
    await db.pool.query('delete from task_notifications');
  });
  afterEach(() => vi.restoreAllMocks());

  it('T1: sends one email to each subscriber who can view, and none to a user who is not subscribed', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    await subscribe('a', ['approver'], 'a@example.com');
    await db.store.profiles.save(
      { providerId: 'kc', sub: 'n' },
      { userName: 'n', email: 'n@example.com', roles: ['viewer'], repos: [] },
    );
    const task = await newTask();
    const run = await startRun(task.id);
    await db.store.spec.saveSpec(task.id, run, '# Spec', {
      questions: [{ id: 'q1', question: 'Which color?', options: ['red', 'blue'], recommended: 0 }],
    });
    await setState(task.id, 'spec_review');
    await notifier().checkAll();
    expect(sender.to()).toEqual(['a@example.com', 'v@example.com']);
    expect(sender.sent[0]?.text).toContain('Which color?');
    expect(sender.sent[0]?.from).toBe('factory@example.com');
  });

  it('T2: the same reason two times, with a new notifier between, sends one email', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    await notifier().checkAll();
    await notifier().checkAll();
    await notifier().checkAll();
    expect(sender.sent).toHaveLength(1);
  });

  it('T3: spec_review then pr_review sends two emails, and a reason that comes back sends again', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    const task = await newTask();
    await setState(task.id, 'spec_review');
    await notifier().checkAll();
    await setState(task.id, 'pr_ready');
    await notifier().checkAll();
    expect(sender.sent.map((m) => m.subject)).toEqual([
      expect.stringContaining(ATTENTION_TITLES.spec_review),
      expect.stringContaining(ATTENTION_TITLES.pr_review),
    ]);
    await setState(task.id, 'coding');
    await notifier().checkAll();
    await setState(task.id, 'pr_ready');
    await notifier().checkAll();
    expect(sender.sent).toHaveLength(3);
  });

  it('T4: stopped and no attention send no email', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    const stopped = await newTask();
    await setState(stopped.id, 'stopped', { note: 'stopped by a person' });
    const coding = await newTask();
    await setState(coding.id, 'coding');
    await notifier().checkAll();
    expect(sender.sent).toEqual([]);
    const rows = await db.pool.query<{ reason: string | null }>(
      'select reason from task_notifications where task_id = $1',
      [stopped.id],
    );
    expect(rows.rows[0]?.reason).toBe('stopped');
  });

  it('T5: a subscriber who cannot view any more, and a profile with no email, get no email', async () => {
    await subscribe('old', ['left-the-team'], 'old@example.com');
    await subscribe('noemail', ['viewer'], null);
    await subscribe('other', ['viewer'], 'other@example.com', 'gone-provider');
    await subscribe('ok', ['viewer'], 'ok@example.com');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    await notifier().checkAll();
    expect(sender.to()).toEqual(['ok@example.com']);
  });

  it('T6: with no email block, the reasons are recorded and nothing is sent, and a later config sends nothing for them', async () => {
    holder = new ConfigHolder(configWith(false));
    await subscribe('v', ['viewer'], 'v@example.com');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    await notifier().checkAll();
    expect(sender.sent).toEqual([]);
    holder = new ConfigHolder(configWith(true));
    await notifier().checkAll();
    expect(sender.sent).toEqual([]);
  });

  const changeSource = () => {
    const listeners = new Set<(m: StreamMessage) => void>();
    return {
      listeners,
      subscribe: (fn: (m: StreamMessage) => void) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      },
      tasksChanged: () => {
        for (const fn of listeners) fn({ type: 'tasks' });
      },
    };
  };

  it('the first start sends nothing for the current reasons, and a change message sends the next one', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    const changes = changeSource();
    const running = notifier();
    await running.start(changes);
    expect(sender.sent).toEqual([]);
    await setState(task.id, 'spec_review');
    changes.tasksChanged();
    await vi.waitFor(() => expect(sender.sent).toHaveLength(1));
    await running.stop();
    expect(changes.listeners.size).toBe(0);
  });

  it('a change message during a check starts one more check', async () => {
    await subscribe('v', ['viewer'], 'v@example.com');
    const [first, second] = [await newTask(), await newTask()];
    const changes = changeSource();
    const running = notifier();
    await running.start(changes);
    let release = () => {};
    sender.gate = new Promise<void>((r) => (release = r));
    await setState(first.id, 'failed', { error: 'boom' });
    changes.tasksChanged();
    await vi.waitFor(() => expect(sender.sent).toHaveLength(1));
    await setState(second.id, 'failed', { error: 'boom' });
    changes.tasksChanged();
    release();
    await vi.waitFor(() => expect(sender.sent).toHaveLength(2));
    await running.stop();
  });

  it('T11: a failed send is logged with no address, the others still get the email, and the record stays', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await subscribe('bad', ['viewer'], 'bad@example.com');
    await subscribe('good', ['viewer'], 'good@example.com');
    sender.failFor.add('bad@example.com');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    await notifier().checkAll();
    expect(sender.to()).toEqual(['good@example.com']);
    const lines = log.mock.calls.map((c) => String(c[0]));
    const failure = lines.find((l) => l.includes('[notifier]'));
    expect(failure).toContain(`task ${task.id}`);
    expect(failure).toContain('failed');
    expect(failure).not.toContain('bad@example.com');
    expect((await db.store.tasks.getTask(task.id))?.state).toBe('failed');
    await notifier().checkAll();
    expect(sender.sent).toHaveLength(1);
  });

  it('in the none mode, a profile of the none user gets the email, in oidc mode it does not', async () => {
    await subscribe('none', [], 'none@example.com', 'none');
    const task = await newTask();
    await setState(task.id, 'failed', { error: 'boom' });
    await notifier().checkAll();
    expect(sender.sent).toEqual([]);
    holder = new ConfigHolder(configWith(true, []));
    await setState(task.id, 'spec_review');
    await notifier().checkAll();
    expect(sender.to()).toEqual(['none@example.com']);
  });
});

describe('attentionEmail', () => {
  const task = (o: Partial<Task> = {}) =>
    ({
      id: 7,
      repo: REPO,
      tracker: 'github',
      issueKey: '42',
      issueNumber: 42,
      title: 'Add a\nbutton',
      ...o,
    }) as Task;

  it('T10: makes a plain text email with the subject, the details, and the link', () => {
    const mail = attentionEmail(task(), { reason: 'failed', details: ['It broke\nbadly', 'second'] }, `${PUBLIC}/`);
    expect(mail.subject).toBe('[ai-factory] [org/a] #42 The task failed');
    expect(mail.text).toBe(`Add a button\nThe task failed\nIt broke badly\nsecond\n\n${PUBLIC}/tasks/7\n`);
    expect(mail.text).not.toMatch(/<[a-z]+>/);
  });

  it('T10: uses the key of a Jira issue', () => {
    const mail = attentionEmail(
      task({ tracker: 'jira', issueKey: 'ABC-9', issueNumber: null }),
      { reason: 'spec_review', details: [] },
      PUBLIC,
    );
    expect(mail.subject).toBe('[ai-factory] [org/a] #ABC-9 The spec waits for approval');
  });
});
