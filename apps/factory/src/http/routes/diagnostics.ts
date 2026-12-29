import { findRepo } from '../../config/select';
import { readStoredLog } from '../../events/run-log-store';
import { existsSync } from 'node:fs';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  type BaselineDto,
  type RepoChecksDto,
  type RunEvent,
  type RunLogDto,
  type TaskFailureDto,
  isRunOfTask,
  newestRound,
  selectLog,
  taskStatus,
} from '@ai-factory/shared';
import { taskAttention } from '../../domain/attention';
import { LogTail, parseEvents, type Redactor } from '../../events/log';
import { can } from '../../access/access';
import { requestUser } from '../auth';
import { badBody } from '../bodies';
import { toTaskDto } from '../dto';
import { BootstrapParams, RunsParams } from '../queries';
import { redactDeep } from '../redact';
import { viewableRun } from '../viewable-run';
import type { RouteContext } from './context';

const LogQuery = z.object({
  tail: z.coerce.number().int().min(1).max(500).default(100),
  grep: z.string().max(200).optional(),
  full: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

const LIMIT_PER_WINDOW = 60;
const LIMIT_WINDOW_MS = 60_000;
const LIMIT_MESSAGE = 'Too many requests. Wait and try again.';

type DiagnosticsContext = Pick<RouteContext, 'store' | 'holder' | 'objects' | 'withTask'> & { redactor: Redactor };

function limitKey(req: FastifyRequest): string {
  try {
    const user = requestUser(req);
    if (user.sub) return `${user.providerId}:${user.sub}`;
  } catch {
    return req.ip;
  }
  return req.ip;
}

export async function register(app: FastifyInstance, ctx: DiagnosticsContext): Promise<void> {
  await app.register(async (scope) => {
    await scope.register(rateLimit, {
      max: LIMIT_PER_WINDOW,
      timeWindow: LIMIT_WINDOW_MS,
      // why: the user is known only after the login hook, so the limit runs in preHandler.
      hook: 'preHandler',
      keyGenerator: limitKey,
      errorResponseBuilder: () => Object.assign(new Error(LIMIT_MESSAGE), { statusCode: 429 }),
    });
    routes(scope, ctx);
  });
}

function routes(app: FastifyInstance, ctx: DiagnosticsContext): void {
  const { store, holder, objects, withTask, redactor } = ctx;

  app.get('/api/repositories/:owner/:name/checks', async (req, reply) => {
    const params = BootstrapParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const repo = `${params.data.owner}/${params.data.name}`;
    const config = holder.current();
    if (!can(requestUser(req), 'view', repo, config) || !findRepo(config, repo)) {
      return reply.code(404).send({ error: 'Repository not found.' });
    }
    const row = (await store.repositories.listRepositories()).find((r) => r.repo === repo);
    const body: RepoChecksDto = {
      repo,
      checkedAt: row?.checkedAt ?? null,
      checks: row?.checks ?? [],
      environmentCheck: row
        ? row.environmentCheck
        : ((await store.environmentChecks.getEnvironmentCheck(repo)) ?? null),
    };
    return redactDeep(body, redactor);
  });

  app.get('/api/runs/:runId/log', async (req, reply) => {
    const params = RunsParams.safeParse(req.params);
    if (!params.success) return badBody(reply, params.error);
    const query = LogQuery.safeParse(req.query);
    if (!query.success) return badBody(reply, query.error);
    const run = await viewableRun(ctx, params.data.runId, req, reply);
    if (!run) return reply;
    let events: RunEvent[] = [];
    if (existsSync(run.logPath)) events = await new LogTail(run.logPath).read();
    else {
      const text = await readStoredLog(objects, run.taskId, run.id);
      if (text !== null) events = parseEvents(text.split('\n'));
    }
    const body: RunLogDto = {
      runId: run.id,
      taskId: run.taskId,
      role: run.role,
      finished: events.some((e) => e.type === 'run.finished'),
      ...selectLog(events, query.data),
    };
    return redactDeep(body, redactor);
  });

  app.get(
    '/api/tasks/:id/failure',
    withTask('view', async (task) => {
      const [runs, specVersions, problems] = await Promise.all([
        store.runs.listRuns(task.id),
        store.spec.listSpecVersions(task.id),
        store.spec.listProblems(task.id),
      ]);
      const dto = toTaskDto(task);
      const attention = taskAttention({ ...dto, runs, specVersions, problems });
      const failedRun =
        [...runs]
          .filter((r) => r.state === 'failed' && isRunOfTask(r, task.step))
          .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0] ?? null;
      const newest = [...specVersions].sort((a, b) => b.version - a.version)[0];
      const baseSha = newest?.baseSha ?? null;
      const row = baseSha ? await store.environmentChecks.getBaselineCheck(task.repo, baseSha) : null;
      const baseline: BaselineDto | null = row
        ? {
            passed: row.passed,
            findings: row.findings,
            logTail: row.logTail,
            seconds: row.seconds,
            checkedAt: row.checkedAt.toISOString(),
          }
        : null;
      const body: TaskFailureDto = {
        taskId: task.id,
        repo: task.repo,
        state: task.state,
        failed: task.state === 'failed' || (taskStatus(task.state) === 'waiting_human' && Boolean(task.error)),
        step: task.step,
        error: task.error,
        attention,
        failedRun: failedRun ? { id: failedRun.id, role: failedRun.role, error: failedRun.error } : null,
        findings: newestRound(runs.filter((r) => isRunOfTask(r, task.step))).flatMap((r) =>
          r.findings.map((f) => ({ runId: r.id, ...f })),
        ),
        baseSha,
        baseline,
      };
      return redactDeep(body, redactor);
    }),
  );
}
