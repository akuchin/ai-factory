import { ANTHROPIC_KEY_ENV, CLAUDE_TOKEN_ENV } from './claude-code';
import { COPILOT_TOKEN_ENV } from './copilot-cli';

export const AGENT_CREDENTIAL_VARS: readonly string[] = [CLAUDE_TOKEN_ENV, ANTHROPIC_KEY_ENV, COPILOT_TOKEN_ENV];
