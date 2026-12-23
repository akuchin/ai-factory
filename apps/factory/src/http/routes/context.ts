import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RunLogStore } from '../../events/run-log-store';
import type { z } from 'zod';
import type { ApprovalUser } from '@ai-factory/shared';
import type { ConfigHolder } from '../../config-holder';
import type { CommentCommands } from '../../commands/comment-commands';
import type { CommandResult, TaskCommands } from '../../commands/task-commands';
import type { ReportQueries } from '../../queries/reports';
import type { RepositoryQueries } from '../../queries/repositories';
import type { Store } from '../../db/store';
import type { Task } from '../../domain/task';
import type { RepoTranslators } from '../../translation/select';
import type { Action, User } from '../access';
import type { ChangeSource } from '../change-hub';

type WithTask = (
  action: Action,
  handler: (task: Task, req: FastifyRequest, reply: FastifyReply, user: User) => unknown,
) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface RouteContext {
  store: Store;
  commands: TaskCommands;
  comments: CommentCommands;
  queries: { reports: ReportQueries; repositories: RepositoryQueries };
  holder: ConfigHolder;
  runLogs: RunLogStore;
  translators: RepoTranslators | null;
  oidc: boolean;
  changes: ChangeSource;
  recheckRepositories: () => Promise<void>;
  withTask: WithTask;
  badBody: (reply: FastifyReply, error: z.ZodError) => FastifyReply;
  authorOf: (req: FastifyRequest) => { author: string; authorProvider?: string; authorSub?: string };
  approvalOf: (req: FastifyRequest) => { user?: ApprovalUser };
  sameUser: (user: User, id: { providerId: string; sub: string }) => boolean;
  visible: (user: User) => (repo: string) => boolean;
}

export function sendResult<T extends object>(reply: FastifyReply, result: CommandResult<T>) {
  if (result.ok) return result;
  const status = { conflict: 409, bad_input: 400, forbidden: 403 }[result.kind];
  return reply.code(status).send({ error: result.error });
}
