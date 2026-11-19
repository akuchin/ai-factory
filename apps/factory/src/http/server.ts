import { existsSync } from 'node:fs';
import type { z } from 'zod';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import type { Client } from '@temporalio/client';
import pg from 'pg';
import {
  CANCELLABLE_STATES,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  TASK_STATE_INFO,
  type ApprovalUser,
  type RunEvent,
  type SpecTranslationDto,
  type StreamMessage,
  type TaskDetailDto,
  type TaskStateDto,
  type TranslationLang,
  TRANSLATION_LANGS,
  type UiConfigDto,
  DEFAULT_REPORT_FROM,
  parsePeriod,
} from '@ai-factory/shared';
import type { ConfigHolder } from '../config-holder';
import { authEnvNames } from '../github/auth';
import { CHANGES_CHANNEL, type Store } from '../db/store';
import type { Task } from '../domain/task';
import { type Action, type User, NONE_USER, authMode, can } from './access';
import type { SettingsService } from '../settings/service';
import { requestUser, setupAuth } from './auth';
import { registerSettingsRoutes } from './settings';
import { toTaskDto } from './dto';
import { epicDetail, storyDetail } from './epic';
import {
  AnswerQuestionsBody,
  ApproveSpecBody,
  EpicActionBody,
  NewCommentBody,
  ResolveProblemBody,
  TranslateCommentBody,
} from './bodies';
import { checkAnswers, checkNewComment } from './comments';
import { parseId, parseUuid } from './params';
import { LogTail } from '../events/log';
import { buildFlowReport } from '../reports/flow';
import {
  approveSpecSignal,
  cancelSignal,
  type EpicAction,
  epicActionSignal,
  requestChangesSignal,
  resolveProblemSignal,
  retrySignal,
  stopSignal,
} from '../temporal/workflows';
import { translateVersion, versionItems } from '../translation/service';
import type { Translator } from '../translation/types';
import { errorMessage, iso, log } from '../util';

export interface ServerDeps {
  holder: ConfigHolder;
  store: Store;
  temporal: Client;
  translator?: Translator | null;
  recheckRepositories: () => Promise<void>;
  settings: SettingsService;
}

export interface ChangeSource {
  subscribe(fn: (m: StreamMessage) => void): () => void;
}

export interface ListenClient {
  on(event: 'notification', fn: (n: { payload?: string }) => void): unknown;
  on(event: 'error', fn: (err: Error) => void): unknown;
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
}

export interface ChangeHubOptions {
  newClient?: () => ListenClient;
  minDelayMs?: number;
  maxDelayMs?: number;
}

/** One Postgres LISTEN connection for all board streams. */
export class ChangeHub {
  private readonly clients = new Set<(m: StreamMessage) => void>();
  private conn: ListenClient | null = null;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private delay: number;
  private readonly newClient: () => ListenClient;

  constructor(url: string, opts: ChangeHubOptions = {}) {
    this.newClient = opts.newClient ?? (() => new pg.Client({ connectionString: url }));
    this.minDelayMs = opts.minDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 30000;
    this.delay = this.minDelayMs;
  }

  private async connectOnce(): Promise<void> {
    const client = this.newClient();
    client.on('notification', (n) => {
      if (client !== this.conn) return;
      const type = n.payload as StreamMessage['type'];
      for (const c of this.clients) c({ type });
    });
    client.on('error', (err) => {
      if (client !== this.conn) return;
      log('http', `LISTEN connection error: ${errorMessage(err)}. Reconnecting.`);
      this.conn = null;
      client.end().catch(() => undefined);
      this.scheduleReconnect();
    });
    try {
      await client.connect();
      await client.query(`listen ${CHANGES_CHANNEL}`);
    } catch (err) {
      client.end().catch(() => undefined);
      throw err;
    }
    if (this.stopped) {
      client.end().catch(() => undefined);
      return;
    }
    this.conn = client;
  }

  async start(): Promise<void> {
    await this.connectOnce();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.connectOnce().then(
        () => {
          if (this.stopped) return;
          this.delay = this.minDelayMs;
          log('http', 'LISTEN connection is up again.');
          for (const c of this.clients) {
            c({ type: 'tasks' });
            c({ type: 'runners' });
            c({ type: 'repositories' });
          }
        },
        (err) => {
          log('http', `LISTEN reconnect failed: ${errorMessage(err)}`);
          this.delay = Math.min(this.delay * 2, this.maxDelayMs);
          this.scheduleReconnect();
        },
      );
    }, this.delay);
  }

  subscribe(fn: (m: StreamMessage) => void): () => void {
    this.clients.add(fn);
    return () => this.clients.delete(fn);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const conn = this.conn;
    this.conn = null;
    await conn?.end().catch(() => undefined);
  }
}

function sse(reply: FastifyReply, req: FastifyRequest) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  let closed = false;
  req.raw.on('close', () => (closed = true));
  return {
    get closed() {
      return closed;
    },
    send(data: unknown, opts: { id?: number; event?: string } = {}) {
      if (closed) return;
      let msg = '';
      if (opts.id !== undefined) msg += `id: ${opts.id}\n`;
      if (opts.event) msg += `event: ${opts.event}\n`;
      msg += `data: ${JSON.stringify(data)}\n\n`;
      res.write(msg);
    },
    comment(text: string) {
      if (!closed) res.write(`: ${text}\n\n`);
    },
    end() {
      if (!closed) res.end();
      closed = true;
    },
    onClose(fn: () => void) {
      req.raw.on('close', fn);
    },
  };
}

const COMMENTS_ONLY_IN_REVIEW = 'Comments are possible only during the spec review.';

/** It does not listen, so tests can call the routes with no network. */
export async function buildHttpApp(deps: ServerDeps & { changes: ChangeSource }) {
  const { holder, store, temporal } = deps;
  const startConfig = holder.current();
  const translator = deps.translator ?? null;
  const app = Fastify({ logger: false });
  await setupAuth(app, startConfig);

  const oidc = authMode({ authProviders: startConfig.authProviders ?? [] }) === 'oidc';
  const sameUser = (user: User, id: { providerId: string; sub: string }) =>
    user.providerId === id.providerId && user.sub === id.sub;
  const authorOf = (req: FastifyRequest) => {
    if (!oidc) return { author: NONE_USER.name };
    const u = requestUser(req);
    return { author: u.name, authorProvider: u.providerId, authorSub: u.sub };
  };
  const approvalOf = (req: FastifyRequest): { user?: ApprovalUser } => {
    if (!oidc) return {};
    const u = requestUser(req);
    return { user: { providerId: u.providerId, sub: u.sub, name: u.name } };
  };

  const visible = (user: User) => (repo: string) => can(user, 'view', repo, holder.current());

  /**
   * 400: bad ID. 404: no task, or no right to view it: the reply is the same, so nobody learns that the task exists.
   * 403: the user can view the task but cannot do the action.
   */
  const withTask =
    (action: Action, handler: (task: Task, req: FastifyRequest, reply: FastifyReply, user: User) => unknown) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = parseId((req.params as { id?: string }).id);
      if (id === null) return reply.code(400).send({ error: 'The task ID must be a positive integer.' });
      const task = await store.getTask(id);
      const user = requestUser(req);
      if (!task || !can(user, 'view', task.repo, holder.current()))
        return reply.code(404).send({ error: 'Task not found.' });
      if (action !== 'view' && !can(user, action, task.repo, holder.current())) {
        return reply.code(403).send({ error: 'You cannot do this action on this repository.' });
      }
      return handler(task, req, reply, user);
    };

  app.get('/api/health', async () => ({ ok: true }));

  app.get(
    '/api/config',
    async (): Promise<UiConfigDto> => ({
      publicUrl: holder.current().publicUrl,
      temporalUiUrl: holder.current().temporal.uiUrl,
      temporalNamespace: holder.current().temporal.namespace,
    }),
  );

  app.get('/api/tasks', async (req) => {
    const canView = visible(requestUser(req));
    return (await store.listTasks()).filter((t) => canView(t.repo)).map(toTaskDto);
  });

  app.get(
    '/api/tasks/:id',
    withTask('view', async (task, _req, _reply, user) => {
      const [
        withRepos,
        runs,
        checkpointVersion,
        spec,
        specVersions,
        comments,
        problems,
        extra,
        prReviews,
        prRounds,
        epic,
        story,
      ] = await Promise.all([
        store.listTaskRepos(task.id),
        store.listRuns(task.id),
        store.checkpointVersion(task.id),
        store.latestSpec(task.id),
        store.listSpecVersions(task.id),
        store.listComments(task.id),
        store.listProblems(task.id),
        store.getTaskExtra(task.id),
        store.listPrReviews(task.id),
        store.listPrRounds(task.id),
        epicDetail(store, task, visible(user)),
        storyDetail(store, task, visible(user)),
      ]);
      const isMine = (identity: { providerId: string; sub: string } | null, author: string) => {
        if (identity) return sameUser(user, identity);
        return !oidc && author === NONE_USER.name;
      };
      const detail: TaskDetailDto = {
        ...toTaskDto(task),
        withRepos,
        runs,
        checkpointVersion,
        spec,
        specVersions,
        comments: comments.map(({ identity, ...c }) => ({ ...c, mine: isMine(identity, c.author) })),
        problems,
        ...extra,
        prReviews,
        prRounds,
        epic,
        story,
      };
      return detail;
    }),
  );

  app.get(
    '/api/tasks/:id/state',
    withTask('view', async (task) => {
      const dto: TaskStateDto = {
        id: task.id,
        repo: task.repo,
        issueNumber: task.issueNumber,
        state: task.state,
        label: TASK_STATE_INFO[task.state].label,
        step: task.step,
        updatedAt: iso(task.updatedAt),
      };
      return dto;
    }),
  );

  app.post(
    '/api/tasks/:id/stop',
    withTask('approve', async (task, _req, reply) => {
      if (!STOPPABLE_STATES.includes(task.state)) {
        return reply.code(409).send({ error: `A task in the state "${task.state}" cannot stop.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(stopSignal);
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/retry',
    withTask('approve', async (task, _req, reply) => {
      if (!RETRYABLE_STATES.includes(task.state)) {
        return reply.code(409).send({ error: `A task in the state "${task.state}" cannot retry.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(retrySignal);
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/cancel',
    withTask('approve', async (task, _req, reply) => {
      if (!CANCELLABLE_STATES.includes(task.state)) {
        return reply.code(409).send({ error: `A task in the state "${task.state}" cannot be cancelled.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(cancelSignal);
      return { ok: true };
    }),
  );

  // The login mode "none" has one user: "you".
  const badBody = (reply: FastifyReply, error: z.ZodError) => {
    const issues = error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    return reply.code(400).send({ error: `Wrong request body: ${issues}.` });
  };

  app.post(
    '/api/tasks/:id/comments',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
      const parsed = NewCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const checked = await checkNewComment(parsed.data, (v) => store.getSpecVersion(task.id, v));
      if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
      return { ...(await store.addComment({ taskId: task.id, ...checked.comment, ...authorOf(req) })), mine: true };
    }),
  );

  app.post(
    '/api/tasks/:id/comments/translate',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
      const parsed = TranslateCommentBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const text = parsed.data.text.trim();
      if (!text) return reply.code(400).send({ error: 'Write the comment text.' });
      if (!translator) return reply.code(503).send({ error: 'The factory has no translator.' });
      try {
        const english = (await translator.translateComment(text, 'ru', 'en')).trim();
        if (!english) throw new Error('The translator returned an empty text.');
        return { text: english };
      } catch (err) {
        log('http', `Translation of a comment of task ${task.id} failed: ${errorMessage(err)}`);
        return reply.code(502).send({ error: `The translation failed: ${errorMessage(err)}` });
      }
    }),
  );

  const commentRoute = (
    action: Action,
    run: (task: Task, commentId: number, reply: FastifyReply, req: FastifyRequest) => Promise<unknown>,
  ) =>
    withTask(action, async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: COMMENTS_ONLY_IN_REVIEW });
      const commentId = parseId((req.params as { commentId?: string }).commentId);
      if (commentId === null) return reply.code(400).send({ error: 'The comment ID must be a positive integer.' });
      return run(task, commentId, reply, req);
    });

  app.delete(
    '/api/tasks/:id/comments/:commentId',
    commentRoute('view', async (task, commentId, reply, req) => {
      const user = requestUser(req);
      if (oidc) {
        const author = await store.commentAuthor(task.id, commentId);
        if (
          author !== undefined &&
          !(author && sameUser(user, author)) &&
          !can(user, 'approve', task.repo, holder.current())
        ) {
          return reply.code(403).send({ error: 'Only the author of the comment or an approver can remove it.' });
        }
      }
      const ok = await store.removeOpenComment(task.id, commentId);
      if (!ok) return reply.code(409).send({ error: 'Only an open comment that no run used can be removed.' });
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/comments/:commentId/resolve',
    commentRoute('view', async (task, commentId, reply) => {
      const ok = await store.resolveComment(task.id, commentId);
      if (!ok) return reply.code(409).send({ error: 'The comment is already resolved.' });
      return { ok: true };
    }),
  );

  app.get(
    '/api/tasks/:id/spec/:version/translation',
    withTask('view', async (task, req, reply): Promise<SpecTranslationDto | undefined> => {
      const { version: v, lang } = { ...(req.params as { version?: string }), ...(req.query as { lang?: string }) };
      if (!(TRANSLATION_LANGS as readonly string[]).includes(lang ?? '')) {
        reply.code(400).send({ error: `Use lang=${TRANSLATION_LANGS.join(' or ')}.` });
        return;
      }
      const l = lang as TranslationLang;
      const version = parseId(v);
      const items = version === null ? null : await versionItems(store, task.id, version);
      if (version === null || !items) {
        reply.code(404).send({ error: 'Spec version not found.' });
        return;
      }
      const hashes = items.map((i) => i.hash);
      let found: Map<string, string>;
      if (!translator) found = new Map();
      else {
        try {
          found = await translateVersion({ store, translator }, task.id, version, l);
        } catch (err) {
          log('http', `Translation of task ${task.id} spec v${version} (${l}) failed: ${errorMessage(err)}`);
          found = await store.getTranslations(l, hashes);
        }
      }
      return { version, lang: l, translations: Object.fromEntries(found) };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/approve',
    withTask('approve', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      const parsed = ApproveSpecBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const { version } = parsed.data;
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== version) {
        return reply
          .code(409)
          .send({ error: `Only the last version (v${latest?.version ?? 0}) can be approved. Reload the page.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(approveSpecSignal, { version, ...approvalOf(req) });
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/answers',
    withTask('view', async (task, req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      const parsed = AnswerQuestionsBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const latest = await store.latestSpec(task.id);
      if (!latest || latest.version !== parsed.data.version) {
        return reply
          .code(409)
          .send({ error: `Only the last version (v${latest?.version ?? 0}) can get answers. Reload the page.` });
      }
      const spec = await store.getSpecVersion(task.id, latest.version);
      if (!spec) return reply.code(409).send({ error: 'The spec version does not exist.' });
      const checked = checkAnswers(parsed.data, spec);
      if (!checked.ok) return reply.code(checked.status).send({ error: checked.error });
      await store.saveAnswers(task.id, spec.version, checked.answers);
      for (const c of checked.comments) await store.addComment({ taskId: task.id, ...c, ...authorOf(req) });
      const handle = temporal.workflow.getHandle(task.workflowId);
      // Open comments of the person also go to the revision. With them, the recommended answers are not enough.
      if (checked.allRecommended && (await store.openComments(task.id)).length === 0) {
        await handle.signal(approveSpecSignal, { version: spec.version, ...approvalOf(req) });
        return { ok: true, approved: true };
      }
      await handle.signal(requestChangesSignal);
      return { ok: true, approved: false };
    }),
  );

  app.post(
    '/api/tasks/:id/spec/request-changes',
    withTask('approve', async (task, _req, reply) => {
      if (task.state !== 'spec_review') return reply.code(409).send({ error: 'The spec does not wait for a review.' });
      if ((await store.openComments(task.id)).length === 0) {
        return reply.code(409).send({ error: 'Add one or more comments first.' });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(requestChangesSignal);
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/epic/action',
    withTask('approve', async (task, req, reply) => {
      if (task.kind !== 'epic') return reply.code(409).send({ error: 'The task is not an epic.' });
      if (task.state !== 'epic_blocked' && task.state !== 'stories_running') {
        return reply.code(409).send({ error: `An epic in the state "${task.state}" takes no decision.` });
      }
      const parsed = EpicActionBody.safeParse(req.body ?? {});
      if (!parsed.success) return badBody(reply, parsed.error);
      const a = parsed.data;
      if ((a.action === 'skip' || a.action === 'restart') && !a.key)
        return reply.code(400).send({ error: 'Give the key of the story.' });
      let signal: EpicAction;
      if (a.action === 'skip' || a.action === 'restart') signal = { action: a.action, key: a.key ?? '' };
      else if (a.action === 'replan') signal = { action: a.action, instruction: (a.instruction ?? '').trim() };
      else signal = { action: a.action };
      await temporal.workflow.getHandle(task.workflowId).signal(epicActionSignal, signal);
      return { ok: true };
    }),
  );

  app.post(
    '/api/tasks/:id/problem/resolve',
    withTask('approve', async (task, req, reply) => {
      if (task.state !== 'needs_spec_change')
        return reply.code(409).send({ error: 'The task does not wait for a decision.' });
      const parsed = ResolveProblemBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        const actionWrong = parsed.error.issues.some((i) => i.path[0] === 'action');
        return actionWrong
          ? reply.code(400).send({ error: 'Use the action "change_spec" or "continue".' })
          : badBody(reply, parsed.error);
      }
      const { action } = parsed.data;
      const instruction = (parsed.data.instruction ?? '').trim();
      if (action === 'continue' && !instruction)
        return reply.code(400).send({ error: 'Write the instruction for the agent.' });
      const { pipeline, specChanges } = await store.getTaskExtra(task.id);
      if (action === 'change_spec' && pipeline && specChanges >= pipeline.maxSpecChanges) {
        return reply
          .code(409)
          .send({ error: `The spec changed ${specChanges} times. The limit is ${pipeline.maxSpecChanges}.` });
      }
      await temporal.workflow.getHandle(task.workflowId).signal(resolveProblemSignal, {
        action,
        instruction: action === 'continue' ? instruction : null,
      });
      return { ok: true };
    }),
  );

  /** Reconnects send Last-Event-ID, and the stream continues after that event. */
  app.get('/api/runs/:runId/events', async (req, reply) => {
    const runId = parseUuid((req.params as { runId?: string }).runId);
    if (runId === null) return reply.code(400).send({ error: 'The run ID must be a UUID.' });
    const run = await store.getRun(runId);
    const task = run && (await store.getTask(run.taskId));
    if (!run || !task || !can(requestUser(req), 'view', task.repo, holder.current())) {
      return reply.code(404).send({ error: 'Run not found.' });
    }
    const header = req.headers['last-event-id'];
    const after =
      Number((Array.isArray(header) ? header[0] : header) ?? (req.query as { after?: string }).after ?? 0) || 0;

    const stream = sse(reply, req);
    const tail = new LogTail(run.logPath);
    let finished = false;
    const pump = async () => {
      const events: RunEvent[] = await tail.read();
      for (const e of events) {
        if (e.seq <= after) continue;
        stream.send(e, { id: e.seq });
        if (e.type === 'run.finished') finished = true;
      }
    };
    await pump();
    if (finished) {
      stream.send({}, { event: 'end' });
      return stream.end();
    }
    if (stream.closed) return;
    let ticks = 0;
    let inFlight = false;
    const timer = setInterval(() => {
      if (stream.closed) return clearInterval(timer);
      if (inFlight) return;
      inFlight = true;
      pump()
        .then(() => {
          if (finished) {
            stream.send({}, { event: 'end' });
            stream.end();
            clearInterval(timer);
          } else if (++ticks % 50 === 0) {
            stream.comment('keep-alive');
          }
        })
        .catch((err) => {
          log('http', `live log error: ${errorMessage(err)}`);
          clearInterval(timer);
          stream.end();
        })
        .finally(() => (inFlight = false));
    }, 300);
    stream.onClose(() => clearInterval(timer));
  });

  /** The dashboard reloads the lists after each message. */
  app.get('/api/stream', async (req, reply) => {
    const stream = sse(reply, req);
    stream.send({ type: 'tasks' });
    const unsubscribe = deps.changes.subscribe((m) => stream.send(m));
    const keepAlive = setInterval(() => stream.comment('keep-alive'), 15000);
    stream.onClose(() => {
      unsubscribe();
      clearInterval(keepAlive);
    });
  });

  /**
   * No repo: all repositories.
   * from and to: a date, an ISO time, or a time before now, for example "-14 days".
   * The default period is the last 30 days.
   */
  app.get('/api/reports/flow', async (req, reply) => {
    const q = req.query as { repo?: string; from?: string; to?: string };
    const user = requestUser(req);
    const repo = q.repo ? q.repo : null;
    // A hidden repository gives the same error as an unknown one.
    if (
      repo &&
      (!holder.current().repositories.some((r) => r.repo === repo) || !can(user, 'view', repo, holder.current()))
    ) {
      return reply.code(400).send({ error: `The repository ${repo} is not in factory.yaml.` });
    }
    let repos: string[] | null = null;
    if (repo) repos = [repo];
    else if (!can(user, 'admin', null, holder.current()))
      repos = holder
        .current()
        .repositories.map((r) => r.repo)
        .filter(visible(user));
    const now = new Date();
    const period = parsePeriod(q.from ?? DEFAULT_REPORT_FROM, q.to ?? '', now);
    if (!period.ok) return reply.code(400).send({ error: period.error });
    const facts = await store.flowFacts(repos, period.from, period.to);
    return buildFlowReport({ repo, from: period.from, to: period.to, now, ...facts });
  });

  app.get('/api/runners', async () => store.listRunners(30));

  app.get('/api/repositories', async (req) => {
    const canView = visible(requestUser(req));
    return (await store.listRepositories())
      .filter((r) => canView(r.repo))
      .map((r) => {
        const auth = holder.current().repositories.find((c) => c.repo === r.repo)?.auth;
        return { ...r, authPresent: Boolean(auth && authEnvNames(auth).every((name) => process.env[name])) };
      });
  });

  app.post('/api/repositories/recheck', async (req, reply) => {
    if (!can(requestUser(req), 'admin', null, holder.current())) {
      return reply.code(403).send({ error: 'Only an admin can recheck the repositories.' });
    }
    await deps.recheckRepositories();
    return { ok: true };
  });

  registerSettingsRoutes(app, { holder, settings: deps.settings, requestUser });

  if (existsSync(startConfig.dashboardDir)) {
    await app.register(fastifyStatic, { root: startConfig.dashboardDir, wildcard: false });
    // The dashboard is a single-page application. Unknown paths get index.html.
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found.' });
      return reply.sendFile('index.html');
    });
  } else {
    log('http', `No dashboard build in ${startConfig.dashboardDir}. Only the API is available.`);
  }

  app.setErrorHandler((err, _req, reply) => {
    const code = (err as { statusCode?: unknown }).statusCode;
    if (typeof code === 'number' && Number.isInteger(code) && code >= 400 && code < 500) {
      reply.code(code).send({ error: errorMessage(err) });
      return;
    }
    log('http', `error: ${errorMessage(err)}`);
    reply.code(500).send({ error: 'Internal server error.' });
  });

  return app;
}

export async function startHttpServer(deps: ServerDeps) {
  const config = deps.holder.current();
  const hub = new ChangeHub(config.databaseUrl);
  await hub.start();
  const app = await buildHttpApp({ ...deps, changes: hub });
  await app.listen({ host: config.listenHost, port: config.listenPort });
  log('http', `Dashboard on http://${config.listenHost}:${config.listenPort} (public URL ${config.publicUrl})`);
  return {
    async close() {
      await hub.stop();
      await app.close();
    },
  };
}
