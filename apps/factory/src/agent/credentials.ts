import type { AgentType } from '../config/schema';
import { type CredentialItem, type CredentialPair, credentialPairs } from './first-credential';

export const CLAUDE_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';
export const ANTHROPIC_KEY_ENV = 'ANTHROPIC_API_KEY';
// why: Copilot CLI reads the token only from this variable.
export const COPILOT_TOKEN_ENV = 'COPILOT_GITHUB_TOKEN';

export const AGENT_CREDENTIAL_VARS: readonly string[] = [CLAUDE_TOKEN_ENV, ANTHROPIC_KEY_ENV, COPILOT_TOKEN_ENV];

export function defaultAs(type: AgentType): string | undefined {
  return type === 'copilot-cli' ? COPILOT_TOKEN_ENV : undefined;
}

export function pairsOf(type: AgentType, items: readonly CredentialItem[]): CredentialPair[] {
  return credentialPairs(items, defaultAs(type));
}

export function permittedAs(type: AgentType): ((as: string) => boolean) | null {
  if (type === 'claude-code') return (as) => as === CLAUDE_TOKEN_ENV || as === ANTHROPIC_KEY_ENV;
  if (type === 'copilot-cli') return (as) => as === COPILOT_TOKEN_ENV;
  return (as) => as.endsWith('_API_KEY');
}
