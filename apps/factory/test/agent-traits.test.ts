import { describe, expect, it } from 'vitest';
import { agentTraits } from '../src/agent/types';
import { SimulatedAgent } from '../src/agent/simulated';
import { ClaudeCodeAgent } from '../src/agent/claude-code';

describe('agentTraits', () => {
  it('gives the traits of a simulated agent and of a container agent', () => {
    expect(agentTraits(new SimulatedAgent(0))).toEqual({
      requiredRunnerType: null,
      usesRepository: false,
      usesWorkspaceInputs: false,
    });
    const container = new ClaudeCodeAgent({ image: 'x' } as never, {} as never, () => 30, {});
    expect(agentTraits(container)).toEqual({
      requiredRunnerType: 'docker',
      usesRepository: true,
      usesWorkspaceInputs: true,
    });
  });
});
