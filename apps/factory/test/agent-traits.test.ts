import { describe, expect, it } from 'vitest';
import { agentTraits } from '../src/agent/types';
import { SimulatedAgent } from '../src/agent/simulated';
import { ClaudeCodeAgent } from '../src/agent/claude-code';

describe('agentTraits', () => {
  it('reads the three fields (R10, R11)', () => {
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

  it('uses the legacy needsRepository when the fields are missing (R12)', () => {
    expect(agentTraits({ needsRepository: true })).toEqual({
      requiredRunnerType: 'docker',
      usesRepository: true,
      usesWorkspaceInputs: true,
    });
    expect(agentTraits({ needsRepository: false })).toEqual({
      requiredRunnerType: null,
      usesRepository: false,
      usesWorkspaceInputs: false,
    });
  });
});
