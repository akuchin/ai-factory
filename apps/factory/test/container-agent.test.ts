import { describe, expect, it } from 'vitest';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { ZERO_USAGE } from '@ai-factory/shared';
import type { ContainerAgentSettings } from '../src/agent/container-agent';
import { FindingsFile } from '../src/agent/contract';
import { installSecretsCommand, issueMarkdown, removeSecretsCommand, startAgentCommand } from '../src/agent/inputs';
import { AgentRunSession, makeLog } from '../src/agent/run-session';
import { type AgentContext, type RepositoryInput, failedResult } from '../src/agent/types';
import { AbortError } from '../src/util';
import { CopilotCliAgent } from '../src/agent/copilot-cli';
import { PromptService } from '../src/prompts/service';
import { agentInput } from './helpers/container-agent';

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
const claude = (env: NodeJS.ProcessEnv) =>
  new TestClaude(
    settings,
    {} as PromptService,
    () => 30,
    () => true,
    env,
  );

describe('the credential of a container agent', () => {
  it('Claude gets only the first variable that is set', () => {
    expect(claude({ A: 'a', B: 'b' }).creds()).toEqual({ A: 'a' });
  });

  it('Claude skips a variable that is not set or empty', () => {
    expect(claude({ B: 'b' }).creds()).toEqual({ B: 'b' });
    expect(claude({ A: '', B: 'b' }).creds()).toEqual({ B: 'b' });
  });

  it('Claude fails when no variable is set', () => {
    expect(() => claude({}).creds()).toThrow('Set one of these environment variables for claude-code: A, B.');
  });

  it('a named agent sends the variable env under the name as, and no other variable', () => {
    const team = {
      ...settings,
      credentialEnv: [{ env: 'TEAM_CLAUDE_TOKEN', as: 'CLAUDE_CODE_OAUTH_TOKEN' }],
    };
    const agent = (env: NodeJS.ProcessEnv) =>
      new TestClaude(
        team,
        {} as PromptService,
        () => 30,
        () => true,
        env,
        'team-claude',
      );
    expect(agent({ TEAM_CLAUDE_TOKEN: 't' }).creds()).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: 't' });
    expect(agent({ TEAM_CLAUDE_TOKEN: 't' }).id).toBe('team-claude');
    expect(agent({ TEAM_CLAUDE_TOKEN: 't' }).type).toBe('claude-code');
    expect(() => agent({ CLAUDE_CODE_OAUTH_TOKEN: 'owner' }).creds()).toThrow(
      'Set one of these environment variables for team-claude: TEAM_CLAUDE_TOKEN.',
    );
  });

  it('Copilot sends only the first variable that is set, as COPILOT_GITHUB_TOKEN', () => {
    const agent = new TestCopilot(
      settings,
      {} as PromptService,
      () => 30,
      () => true,
      { A: 'a', B: 'b' },
    );
    expect(agent.creds()).toEqual({ COPILOT_GITHUB_TOKEN: 'a' });
  });
});

describe('the settings of a container agent', () => {
  it('R12: reads the models and the image at each call', () => {
    let current = settings;
    const agent = new TestClaude(
      () => current,
      {} as PromptService,
      () => 30,
      () => true,
      {},
    );
    expect(agent.modelFor('base')).toBe('a');
    expect(agent.defaultImage).toBe('x');
    current = { ...settings, models: { ...settings.models, base: 'b' }, image: 'y' };
    expect(agent.modelFor('base')).toBe('b');
    expect(agent.defaultImage).toBe('y');
  });
});

describe('the secret and agent commands', () => {
  it('gives each path as one argument of the script', () => {
    const install = installSecretsCommand(['a/b.env', `a b'c`]);
    expect(install.slice(0, 2)).toEqual(['sh', '-c']);
    expect(install.slice(3)).toEqual(['sh', 'a/b.env', `a b'c`]);
    expect(removeSecretsCommand(['a/b.env', `a b'c`])).toEqual(['rm', '-f', '--', 'a/b.env', `a b'c`]);
  });

  it('gives each part of the agent command as one argument', () => {
    const cmd = startAgentCommand(['claude', '-p', `it's`]);
    expect(cmd.slice(0, 2)).toEqual(['sh', '-c']);
    expect(cmd.slice(3)).toEqual(['sh', 'claude', '-p', `it's`]);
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
  it('has the outcome failed, the error, and no usage', () => {
    expect(failedResult('e')).toMatchObject({ outcome: 'failed', error: 'e', usage: ZERO_USAGE });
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

describe('the no-agent mode of a container agent', () => {
  it('R6: runs the setup and the prepare script, not the agent process or finish.sh, and reports the setup phases', async () => {
    const prompts = await PromptService.create();
    const agent = new TestClaude(
      settings,
      prompts,
      () => 30,
      () => true,
      { A: 'a' },
    );
    const commands: string[][] = [];
    const envs: Record<string, string>[] = [];
    const order: string[] = [];
    const runner = {
      name: 'fake',
      type: 'docker',
      host: 'local',
      slots: 1,
      start: async () => ({ id: 'w', runner: 'fake', runId: 'r' }),
      copyIn: async (_ws: unknown, files: Record<string, unknown>) => {
        order.push(`copy ${Object.keys(files).join(' ')}`);
      },
      exec: async (_ws: unknown, cmd: string[], opts: { env?: Record<string, string> }) => {
        commands.push(cmd);
        order.push(cmd.join(' '));
        envs.push(opts.env ?? {});
        return { exitCode: 0 };
      },
      copyOut: async () => ({}),
      remove: async () => {},
      listOrphans: async () => [],
      health: async () => ({ ok: true, detail: '' }),
    };
    const repository: RepositoryInput = {
      bundle: new Uint8Array(),
      defaultBranch: 'main',
      baseSha: 'b'.repeat(40),
      branch: 'factory/1',
      branchTip: 'c'.repeat(40),
      gitAuthor: { name: 'T', email: 't@example.com' },
      with: [
        { repo: 'o/api', path: 'api', bundle: new Uint8Array(), defaultBranch: 'main', baseSha: 'd', branchTip: null },
        { repo: 'o/web', path: 'web', bundle: new Uint8Array(), defaultBranch: 'main', baseSha: 'e', branchTip: null },
      ],
    };
    const input = agentInput({
      repository,
      prepare: { script: 'echo ok', source: '.ai-factory/prepare.sh', maxSeconds: 60 },
      secrets: { env: {}, files: [{ secret: 'key', path: 'conf/key.env', content: new Uint8Array([1]) }] },
    });
    const ctx = {
      runner,
      workspace: { id: 'w', runner: 'fake', runId: 'r' },
      emit: () => {},
      signal: new AbortController().signal,
      onSetup: (phase: string) => order.push(`phase ${phase}`),
    } as unknown as AgentContext;
    const r = await agent.prepareForCheck(input, ctx);
    expect(r.outcome).toBe('succeeded');
    const joined = commands.map((c) => c.join(' '));
    expect(joined.some((c) => c.includes('/work/in/setup.sh'))).toBe(true);
    const prepare = joined.findIndex((c) => c.includes('prepare-run.sh'));
    expect(prepare).toBeGreaterThanOrEqual(0);
    expect(envs[prepare]?.FACTORY_STEP).toBe('sync');
    expect(envs[prepare]?.FACTORY_WITH).toBe('api web');
    const steps = [
      'phase copy',
      'in/prompt.md',
      'phase repository_setup',
      '/work/in/setup.sh',
      'phase ready',
      'in/secrets/0',
      '/work/in/prepare-run.sh',
    ].map((text) => order.findIndex((entry) => entry.includes(text)));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(joined.some((c) => c.includes('finish.sh'))).toBe(false);
    expect(joined.some((c) => c.includes('prompt.md'))).toBe(false);
  });
});

describe('issueMarkdown', () => {
  const issue = { repo: 'o/r', number: 1, title: 'T', body: 'B', url: 'u', readAt: '' };
  const comment = { author: 'owner', body: 'Use X.', createdAt: '2026-11-25' };

  it('tells the agent how many comments it does not get', () => {
    expect(issueMarkdown({ ...issue, comments: [comment], hiddenComments: 2 })).toBe(
      '# T\n\nIssue: u\n\nB\n\n## Comments\n\n### owner at 2026-11-25\n\nUse X.\n\n' +
        '2 comments of users with no access to the repository are not shown.\n',
    );
    expect(issueMarkdown({ ...issue, comments: [], hiddenComments: 0 })).toBe('# T\n\nIssue: u\n\nB\n');
    expect(issueMarkdown({ ...issue, comments: [comment] })).not.toContain('not shown');
  });
});

describe('the MCP variables of a container agent', () => {
  it('R1, R2: only the agent command gets them, and the files are copied', async () => {
    const prompts = await PromptService.create();
    const agent = new TestClaude(
      settings,
      prompts,
      () => 30,
      () => true,
      { A: 'a' },
    );
    const execEnvs: Record<string, string>[] = [];
    const detachedEnvs: Record<string, string>[] = [];
    const copied: string[] = [];
    const runner = {
      name: 'fake',
      type: 'docker',
      host: 'local',
      slots: 1,
      copyIn: async (_w: unknown, files: Record<string, Uint8Array>) => {
        copied.push(...Object.keys(files));
      },
      exec: async (_ws: unknown, _cmd: string[], opts: { env?: Record<string, string> }) => {
        execEnvs.push(opts.env ?? {});
        return { exitCode: 0 };
      },
      execDetached: async (_ws: unknown, _cmd: string[], opts: { env?: Record<string, string> }) => {
        detachedEnvs.push(opts.env ?? {});
      },
      follow: async () => {
        throw new Error('stop');
      },
      copyOut: async () => ({}),
    };
    const repository: RepositoryInput = {
      bundle: new Uint8Array(),
      defaultBranch: 'main',
      baseSha: 'b'.repeat(40),
      branch: 'factory/1',
      branchTip: null,
      gitAuthor: { name: 'T', email: 't@example.com' },
      with: [],
    };
    const input = agentInput({
      repository,
      prepare: { script: 'echo ok', source: '.ai-factory/prepare.sh', maxSeconds: 60 },
      mcp: { servers: [], env: { FACTORY_MCP_X: 'v' }, skipped: [] },
    });
    const ctx = {
      runner,
      workspace: { id: 'w', runner: 'fake', runId: 'r' },
      emit: () => {},
      signal: new AbortController().signal,
    } as unknown as AgentContext;
    await expect(agent.run(input, ctx)).rejects.toThrow('stop');
    expect(copied).toContain('mcp.json');
    expect(detachedEnvs[0]?.FACTORY_MCP_X).toBe('v');
    expect(execEnvs.some((e) => 'FACTORY_MCP_X' in e)).toBe(false);
  });
});

describe('the attachments of the issue', () => {
  it('copies the files to the container, and then keeps no bytes of them in the agent input', async () => {
    const agent = new TestClaude(
      settings,
      await PromptService.create(),
      () => 30,
      () => true,
      { A: 'a' },
    );
    const copied: Record<string, Uint8Array> = {};
    const stop = async () => {
      throw new Error('stop');
    };
    const order: string[] = [];
    const runner = {
      name: 'fake',
      type: 'docker',
      host: 'local',
      slots: 1,
      copyIn: async (_w: unknown, files: Record<string, Uint8Array>) => {
        Object.assign(copied, files);
      },
      exec: async () => ({ exitCode: 0 }),
      execDetached: async () => void order.push('start'),
      follow: stop,
      copyOut: async () => ({}),
    };
    const content = new Uint8Array([1, 2, 3]);
    const input = agentInput({
      repository: {
        bundle: new Uint8Array(),
        defaultBranch: 'main',
        baseSha: 'b'.repeat(40),
        branch: 'factory/1',
        branchTip: null,
        gitAuthor: { name: 'T', email: 't@example.com' },
        with: [],
      },
      issueAttachments: { files: [{ name: '1.pdf', content }], unshown: [] },
    });
    const ctx = {
      runner,
      workspace: { id: 'w', runner: 'fake', runId: 'r' },
      emit: () => {},
      signal: new AbortController().signal,
      saveLog: async () => void order.push('log saved'),
    } as unknown as AgentContext;
    await expect(agent.run(input, ctx)).rejects.toThrow('stop');
    expect(order).toEqual(['log saved', 'start']);
    expect(copied['in/attachments/1.pdf']).toEqual(content);
    expect(input.issueAttachments?.files).toEqual([]);
  });
});
