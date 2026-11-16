import { ANTHROPIC_KEY_ENV, CLAUDE_TOKEN_ENV } from './claude-code';
import { COPILOT_TOKEN_ENV } from './copilot-cli';

/** An environment must not set them, and the redactor hides their values. */
export const AGENT_CREDENTIAL_VARS: readonly string[] = [CLAUDE_TOKEN_ENV, ANTHROPIC_KEY_ENV, COPILOT_TOKEN_ENV];
