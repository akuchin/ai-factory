import type { FastifyReply, FastifyRequest } from 'fastify';
import { can } from '../access/access';
import type { ConfigHolder } from '../config-holder';
import type { Store } from '../db/store';
import { requestUser } from './auth';
import { parseUuid } from './params';

export async function viewableRun(
  {
    store,
    holder,
  }: { store: { runs: Pick<Store['runs'], 'getRun'>; tasks: Pick<Store['tasks'], 'getTask'> }; holder: ConfigHolder },
  id: string | undefined,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  const runId = parseUuid(id);
  if (runId === null) {
    void reply.code(400).send({ error: 'The run ID must be a UUID.' });
    return null;
  }
  const run = await store.runs.getRun(runId);
  const task = run && (await store.tasks.getTask(run.taskId));
  if (!run || !task || !can(requestUser(req), 'view', task.repo, holder.current())) {
    void reply.code(404).send({ error: 'Run not found.' });
    return null;
  }
  return run;
}
