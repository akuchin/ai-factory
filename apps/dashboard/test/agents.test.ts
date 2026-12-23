import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentIcon } from '../src/agent';

vi.mock('../src/api', () => ({
  api: {
    agents: async () => [
      { name: 'simulated', type: 'simulated' },
      { name: 'claude-code', type: 'claude-code' },
      { name: 'team-claude', type: 'claude-code' },
    ],
  },
}));

describe('the agent types', () => {
  beforeEach(() => vi.resetModules());

  it('shows the icon of the type for a named agent', async () => {
    const { agentTypeOf, loadAgents, agentNames } = await import('../src/agents');
    expect(agentIcon(agentTypeOf('team-claude'))).toBeUndefined();
    await loadAgents();
    expect(agentIcon(agentTypeOf('team-claude'))).toBe('i-simple-icons-claude');
    expect(agentNames()).toEqual(['simulated', 'claude-code', 'team-claude']);
  });

  it('shows no icon for an unknown name', async () => {
    const { agentTypeOf, loadAgents } = await import('../src/agents');
    await loadAgents();
    expect(agentIcon(agentTypeOf('gone'))).toBeUndefined();
  });
});
