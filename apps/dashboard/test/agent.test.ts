import { describe, expect, it } from 'vitest';
import { agentIcon } from '../src/agent';

describe('agentIcon', () => {
  it('gives the icon of each known agent', () => {
    expect(agentIcon('claude-code')).toBe('i-simple-icons-claude');
    expect(agentIcon('copilot-cli')).toBe('i-simple-icons-githubcopilot');
    expect(agentIcon('opencode')).toBe('i-lucide-square-terminal');
    expect(agentIcon('simulated')).toBe('i-lucide-bot-message-square');
  });

  it('gives nothing for an unknown agent', () => {
    expect(agentIcon('codex')).toBeUndefined();
    expect(agentIcon('')).toBeUndefined();
    expect(agentIcon('constructor')).toBeUndefined();
  });
});
