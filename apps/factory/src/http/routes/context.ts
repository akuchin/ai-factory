import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Client } from '@temporalio/client';
import type { z } from 'zod';
import type { ApprovalUser } from '@ai-factory/shared';
import type { ConfigHolder } from '../../config-holder';
import type { CommandResult, TaskCommands } from '../../commands/task-commands';
import type { Store } from '../../db/store';
import type { Task } from '../../domain/task';
import type { Translator } from '../../translation/types';
import type { Action, User } from '../access';
import type { ChangeSource } from '../change-hub';

export type WithTask = (
  action: Action,
  handler: (task: Task, req: FastifyRequest, reply: FastifyReply, user: User) => unknown,
) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface RouteContext {
  store: Store;
  temporal: Client;
  commands: TaskCommands;
  holder: ConfigHolder;
  translator: Translator | null;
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
  return reply.code(result.kind === 'conflict' ? 409 : 400).send({ error: result.error });
}
