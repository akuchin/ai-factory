import { describe, expect, it } from 'vitest';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { ZERO_USAGE } from '@ai-factory/shared';
import {
  type ContainerAgentSettings,
  FindingsFile,
  secretsInstallScript,
  secretsRemoveScript,
} from '../src/agent/container-agent';
import { AgentRunSession, makeLog } from '../src/agent/run-session';
import { shQuote } from '../src/agent/shell';
import { type AgentContext, type RepositoryInput, failedResult } from '../src/agent/types';
import { AbortError } from '../src/util';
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

describe('the settings of a container agent', () => {
  it('R12: reads the models and the image at each call', () => {
    let current = settings;
    const agent = new TestClaude(() => current, {} as PromptService, {});
    expect(agent.modelFor('base')).toBe('a');
    expect(agent.defaultImage).toBe('x');
    current = { ...settings, models: { ...settings.models, base: 'b' }, image: 'y' };
    expect(agent.modelFor('base')).toBe('b');
    expect(agent.defaultImage).toBe('y');
  });
});

describe('shQuote and the secret scripts', () => {
  it('quotes a text', () => {
    expect(shQuote('abc')).toBe(`'abc'`);
    expect(shQuote('')).toBe(`''`);
    expect(shQuote(`a'b`)).toBe(`'a'\\''b'`);
  });

  it('keeps the old scripts for the paths that the config permits', () => {
    expect(secretsInstallScript(['a/b.env', 'c'])).toBe(
      `set -eu\ninstall -D -m 600 /work/in/secrets/0 'a/b.env'\ninstall -D -m 600 /work/in/secrets/1 'c'\nrm -rf /work/in/secrets\n`,
    );
    expect(secretsRemoveScript(['a/b.env', 'c'])).toBe(`rm -f 'a/b.env' 'c'\n`);
  });

  it('gives a path with a quote or a space as one argument', () => {
    expect(secretsInstallScript([`a b'c`])).toContain(`'a b'\\''c'\n`);
    expect(secretsRemoveScript([`a b'c`])).toBe(`rm -f 'a b'\\''c'\n`);
  });
});

function session(exitCode: number, signal = new AbortController().signal, stderr: string[] = []) {
  const runner = {
    exec: async (_ws: unknown, _cmd: string[], opts: { onStderr?: (l: string) => void }) => {
      for (const l of stderr) opts.onStderr?.(l);
      return { exitCode };
    },
  };
  const ctx = { runner, workspace: {}, emit: () => {}, signal } as unknown as AgentContext;
  return new AgentRunSession(
    ctx,
    {} as RepositoryInput,
    makeLog(() => {}),
    {},
  );
}

describe('AgentRunSession.mustExec', () => {
  const text = (c: number) => `Failed with ${c}`;

  it('passes on exit code 0', async () => {
    await expect(session(0).mustExec(['x'], text)).resolves.toBeUndefined();
  });

  it('throws the text and the stderr tail on a bad exit code', async () => {
    await expect(session(2, undefined, ['boom']).mustExec(['x'], text)).rejects.toThrow('Failed with 2: boom');
  });

  it('throws AbortError when the signal is aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(session(1, ac.signal).mustExec(['x'], text)).rejects.toBeInstanceOf(AbortError);
  });
});

describe('failedResult', () => {
  it('has defaults', () => {
    expect(failedResult('e')).toEqual({
      outcome: 'failed',
      summary: 'The agent run failed.',
      error: 'e',
      checkpoint: null,
      outputs: {},
      findings: [],
      usage: ZERO_USAGE,
    });
  });

  it('takes options', () => {
    const r = failedResult('e', { summary: 's', model: 'm', outputs: { a: new Uint8Array() } });
    expect(r).toMatchObject({ summary: 's', model: 'm' });
    expect(Object.keys(r.outputs)).toEqual(['a']);
  });
});

describe('FindingsFile', () => {
  it('turns an unknown severity into info', () => {
    const r = FindingsFile.parse([{ severity: 'huge', title: 't' }]);
    expect(r[0]?.severity).toBe('info');
  });
});
