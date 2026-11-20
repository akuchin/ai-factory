import type { FastifyInstance } from 'fastify';
import {
  CANCELLABLE_STATES,
  RETRYABLE_STATES,
  STOPPABLE_STATES,
  TASK_STATE_INFO,
  type TaskDetailDto,
  type TaskStateDto,
} from '@ai-factory/shared';
import { NONE_USER } from '../access';
import { toTaskDto } from '../dto';
import { epicDetail, storyDetail } from '../epic';
import { ResolveProblemBody } from '../bodies';
import { cancelSignal, resolveProblemSignal, retrySignal, stopSignal } from '../../temporal/workflows';
import { iso } from '../../util';
import { requestUser } from '../auth';
import type { RouteContext } from './context';

export function register(app: FastifyInstance, ctx: RouteContext): void {
  const { store, temporal, oidc, withTask, badBody, sameUser, visible } = ctx;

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
}
