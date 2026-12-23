import { createHmac, hkdfSync, randomBytes } from 'node:crypto';
import type { ApiTokenRow } from '../db/api-tokens';
import type { User } from '../access/access';

const PREFIX_LENGTH = 12;

export function tokenKey(sessionKeyHex: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(sessionKeyHex, 'hex'), Buffer.alloc(0), 'ai-factory api tokens', 32),
  );
}

export function newTokenValue(): string {
  return `aif_${randomBytes(32).toString('base64url')}`;
}

export function tokenHash(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('hex');
}

export function tokenPrefix(value: string): string {
  return value.slice(0, PREFIX_LENGTH);
}

export function tokenUserOf(row: ApiTokenRow): User {
  return {
    providerId: row.provider_id,
    sub: row.sub,
    name: row.user_name,
    email: null,
    roles: row.roles,
    tokenRepos: row.repos,
  };
}

export const isExpired = (row: Pick<ApiTokenRow, 'expires_at'>) =>
  row.expires_at !== null && row.expires_at.getTime() <= Date.now();
