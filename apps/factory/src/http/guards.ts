import type { FastifyReply, FastifyRequest } from 'fastify';
import { can, type User } from '../access/access';
import type { ConfigHolder } from '../config-holder';
import { requestUser } from './auth';

export function adminGuard(holder: ConfigHolder, error: string, userOf: (req: FastifyRequest) => User = requestUser) {
  return (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (can(userOf(req), 'admin', null, holder.current())) return true;
    void reply.code(403).send({ error });
    return false;
  };
}
