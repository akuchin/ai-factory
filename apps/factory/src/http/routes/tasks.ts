import type { FastifyInstance } from 'fastify';
import { TASK_STATE_INFO, type TaskDetailDto, type TaskStateDto } from '@ai-factory/shared';
import { NONE_USER } from '../access';
import { toTaskDto } from '../dto';
import { epicDetail, storyDetail } from '../epic';
import { ResolveProblemBody } from '../bodies';
import { iso } from '../../util';
import { requestUser } from '../auth';
import { type RouteContext, sendResult } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, commands, oidc, withTask, badBody, sameUser, visible } = ctx;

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
