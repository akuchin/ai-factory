import { describe, expect, it } from 'vitest';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import type { ContainerAgentSettings } from '../src/agent/container-agent';
import { CopilotCliAgent } from '../src/agent/copilot-cli';
import type { PromptService } from '../src/prompts/service';

const settings: ContainerAgentSettings = {
  models: { 'x-strong': 'a', strong: 'a', base: 'a', light: 'a' },
  credentialEnv: ['A', 'B'],
  image: 'x',
};

class TestClaude extends ClaudeCodeAgent {
  creds() {
    return this.credentials();
  }
}
class TestCopilot extends CopilotCliAgent {
  creds() {
    return this.credentials();
  }
}
const claude = (env: NodeJS.ProcessEnv) => new TestClaude(settings, {} as PromptService, env);

describe('the credential of a container agent', () => {
  it('Claude gets only the first variable that is set', () => {
    expect(claude({ A: 'a', B: 'b' }).creds()).toEqual({ A: 'a' });
  });

  it('Claude skips a variable that is not set or empty', () => {
    expect(claude({ B: 'b' }).creds()).toEqual({ B: 'b' });
    expect(claude({ A: '', B: 'b' }).creds()).toEqual({ B: 'b' });
  });

  it('Claude fails when no variable is set', () => {
    expect(() => claude({}).creds()).toThrow('Set one of these environment variables for Claude Code: A, B.');
  });

  it('Copilot gets the first variable as COPILOT_GITHUB_TOKEN', () => {
    const agent = new TestCopilot(settings, {} as PromptService, { A: 'a', B: 'b' });
    expect(agent.creds()).toEqual({ COPILOT_GITHUB_TOKEN: 'a' });
  });
});
