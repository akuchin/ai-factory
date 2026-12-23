import type { AgentType } from '../config';
import { ANTHROPIC_KEY_ENV, CLAUDE_TOKEN_ENV } from './claude-code';
import { COPILOT_TOKEN_ENV } from './copilot-cli';
import { type CredentialItem, type CredentialPair, credentialPairs } from './first-credential';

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
