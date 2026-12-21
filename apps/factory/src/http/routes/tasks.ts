import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  FINISHED_GROUP_STATES,
  FINISHED_STATES,
  type FinishedTasksDto,
  TASK_STATE_INFO,
  type TaskDetailDto,
  type TaskState,
  type TaskStateDto,
  resolvePipeline,
} from '@ai-factory/shared';
import { NONE_USER } from '../access';
import { toTaskDto } from '../dto';
import { epicDetail, storyDetail } from '../epic';
import { ResolveProblemBody } from '../bodies';
import { FinishedTasksQuery } from '../queries';
import { repoLanguages } from '../../config';
import { taskAttention } from '../../domain/attention';
import { iso } from '../../util';
import { requestUser } from '../auth';
import { type RouteContext, sendResult } from './context';

export function register(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'store' | 'commands' | 'holder' | 'oidc' | 'withTask' | 'badBody' | 'sameUser' | 'visible'>,
): void {
  registerReads(app, ctx);
  registerActions(app, ctx);
}

function registerReads(
  app: FastifyInstance,
  ctx: Pick<RouteContext, 'store' | 'holder' | 'oidc' | 'withTask' | 'badBody' | 'sameUser' | 'visible'>,
): void {
  const { store, holder, oidc, withTask, badBody, sameUser, visible } = ctx;

  const visibleRepos = async (req: FastifyRequest) => (await store.taskRepos()).filter(visible(requestUser(req)));

  app.get('/api/tasks/live', async (req) => (await store.listLiveTasks(await visibleRepos(req))).map(toTaskDto));

  app.get('/api/tasks/finished', async (req, reply): Promise<FinishedTasksDto | FastifyReply> => {
    const parsed = FinishedTasksQuery.safeParse(req.query);
    if (!parsed.success) return badBody(reply, parsed.error);
    const { group, repo, q, offset, limit } = parsed.data;
    const repos = await visibleRepos(req);
    const filter = (states: readonly TaskState[]) => ({ repos, repo: repo || null, text: q || null, states });
    const [tasks, done, cancelled, total] = await Promise.all([
      store.finishedTasks(filter(group === 'all' ? FINISHED_STATES : FINISHED_GROUP_STATES[group]), { offset, limit }),
      store.countFinished(filter(FINISHED_GROUP_STATES.done)),
      store.countFinished(filter(FINISHED_GROUP_STATES.cancelled)),
      store.countTasks(repos),
    ]);
    return { tasks: tasks.map(toTaskDto), done, cancelled, total };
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
        log,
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
        store.stateLog([task.id]),
      ]);
      const isMine = (identity: { providerId: string; sub: string } | null, author: string) => {
        if (identity) return sameUser(user, identity);
        return !oidc && author === NONE_USER.name;
      };
      const { withRepos: selectedRepos, ...extraRest } = extra;
      const choices = (holder.current().repositories.find((r) => r.repo === task.repo)?.with ?? []).map((w) => ({
        repo: w.repo,
        path: w.path,
        always: w.always,
        hasBranch: withRepos.some((x) => x.repo === w.repo),
      }));
      const base = {
        ...toTaskDto(task),
        withRepos,
        runs,
        checkpointVersion,
        spec,
        specVersions,
        translationLangs: repoLanguages(holder.current(), task.repo),
        comments: comments.map(({ identity, ...c }) => ({ ...c, mine: isMine(identity, c.author) })),
        problems,
        ...extraRest,
        withSelection: extra.pipeline ? resolvePipeline(extra.pipeline).withSelection : 'all',
        withChoices: choices,
        selectedRepos,
        prReviews,
        prRounds,
        epic,
        story,
        history: log.get(task.id) ?? [],
      };
      const detail: TaskDetailDto = { ...base, attention: taskAttention(base) };
      return detail;
    }),
  );

  app.get(
    '/api/tasks/:id/state',
    withTask('view', async (task) => {
      const dto: TaskStateDto = {
        id: task.id,
        repo: task.repo,
        tracker: task.tracker,
        issueKey: task.issueKey,
        issueNumber: task.issueNumber,
        state: task.state,
        label: TASK_STATE_INFO[task.state].label,
        step: task.step,
        updatedAt: iso(task.updatedAt),
      };
      return dto;
    }),
  );
}

function registerActions(app: FastifyInstance, ctx: Pick<RouteContext, 'commands' | 'withTask' | 'badBody'>): void {
  const { commands, withTask, badBody } = ctx;

  app.post(
    '/api/tasks/:id/stop',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.stop(task))),
  );

  app.post(
    '/api/tasks/:id/retry',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.retry(task))),
  );

  app.post(
    '/api/tasks/:id/resolve-conflicts',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.resolveConflicts(task))),
  );

  app.post(
    '/api/tasks/:id/fix-checks',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.fixChecks(task))),
  );

  app.post(
    '/api/tasks/:id/cancel',
    withTask('approve', async (task, _req, reply) => sendResult(reply, await commands.cancel(task))),
  );

  app.post(
    '/api/tasks/:id/problem/resolve',
    withTask('approve', async (task, req, reply) => {
      const wrong = commands.precheck('resolveProblem', task);
      if (wrong) return sendResult(reply, wrong);
      const parsed = ResolveProblemBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        const actionWrong = parsed.error.issues.some((i) => i.path[0] === 'action');
        return actionWrong
          ? reply.code(400).send({ error: 'Use the action "change_spec" or "continue".' })
          : badBody(reply, parsed.error);
      }
      return sendResult(reply, await commands.resolveProblem(task, parsed.data));
    }),
  );
}
