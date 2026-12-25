import type { AttentionReason } from '@ai-factory/shared';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import type { Subscriber } from '../db/profiles';
import { taskAttention } from '../domain/attention';
import type { Task } from '../domain/task';
import { type User, authMode, can } from '../access/access';
import type { ChangeSource } from '../events/change-hub';
import { errorMessage, log } from '../util';
import { attentionEmail } from './email';
import type { MailSender } from './mail-sender';

const CANDIDATE_STATES = ['failed', 'stopped', 'spec_review', 'needs_spec_change', 'epic_blocked', 'pr_ready'] as const;
const EMAIL_REASONS: readonly AttentionReason[] = [
  'spec_questions',
  'spec_review',
  'pr_review',
  'failed',
  'needs_spec_change',
  'blocking_findings',
  'epic_blocked',
];

interface Deps {
  holder: ConfigHolder;
  store: Store;
  sender: MailSender;
}

export class Notifier {
  private unsubscribe: (() => void) | null = null;
  private current: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(private readonly deps: Deps) {}

  async start(changes: ChangeSource): Promise<void> {
    const baseline = !(await this.deps.store.taskNotifications.hasRecords());
    this.unsubscribe = changes.subscribe((m) => {
      if (m.type === 'tasks') void this.schedule(false);
    });
    await this.schedule(baseline);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.current;
  }

  private schedule(quiet: boolean): Promise<void> {
    if (this.current) {
      this.again = true;
      return this.current;
    }
    const run = async () => {
      let first = quiet;
      do {
        this.again = false;
        try {
          await this.checkAll(first);
        } catch (err) {
          log('notifier', `The check of the tasks failed: ${errorMessage(err)}`);
        }
        first = false;
      } while (this.again && !this.stopped);
    };
    this.current = run().finally(() => {
      this.current = null;
    });
    return this.current;
  }

  async checkAll(quiet = false): Promise<void> {
    const { store } = this.deps;
    const candidates = new Map<number, Task>();
    for (const task of await store.tasks.tasksInStates(CANDIDATE_STATES)) candidates.set(task.id, task);
    for (const id of await store.taskNotifications.tasksWithReason()) {
      if (candidates.has(id)) continue;
      const task = await store.tasks.getTask(id);
      if (task) candidates.set(id, task);
    }
    for (const task of candidates.values()) {
      try {
        await this.checkTask(task, quiet);
      } catch (err) {
        log('notifier', `The check of task ${task.id} failed: ${errorMessage(err)}`);
      }
    }
  }

  private async checkTask(task: Task, quiet: boolean): Promise<void> {
    const { store, holder } = this.deps;
    const [runs, specVersions, problems] = await Promise.all([
      store.runs.listRuns(task.id),
      store.spec.listSpecVersions(task.id),
      store.spec.listProblems(task.id),
    ]);
    const attention = taskAttention({
      state: task.state,
      step: task.step,
      note: task.note,
      error: task.error,
      prUrl: task.prUrl,
      prRound: task.prRound,
      runs,
      specVersions,
      problems,
    });
    const changed = await store.taskNotifications.claimReason(task.id, attention?.reason ?? null);
    if (!changed || quiet || !attention || !EMAIL_REASONS.includes(attention.reason)) return;
    const config = holder.current();
    const email = config.notifications?.email;
    if (!email) return;
    const { subject, text } = attentionEmail(task, attention, config.publicUrl);
    for (const subscriber of await store.profiles.subscribersOf(task.repo)) {
      if (!subscriber.email || !this.mayView(subscriber, task.repo)) continue;
      try {
        await this.deps.sender.send({ from: email.from, to: subscriber.email, subject, text });
      } catch (err) {
        const message = errorMessage(err).split(subscriber.email).join('<address>');
        log('notifier', `The email for task ${task.id} (${attention.reason}) failed: ${message}`);
      }
    }
  }

  private mayView(subscriber: Subscriber, repo: string): boolean {
    const config = this.deps.holder.current();
    if (authMode(config) === 'oidc') {
      const known = config.authProviders.some((p) => p.id === subscriber.providerId);
      if (!known || subscriber.providerId === 'none') return false;
    }
    const user: User = {
      providerId: subscriber.providerId,
      sub: subscriber.sub,
      name: subscriber.userName,
      email: subscriber.email,
      roles: subscriber.roles,
    };
    return can(user, 'view', repo, config);
  }
}
