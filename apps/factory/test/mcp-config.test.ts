import { describe, expect, it } from 'vitest';
import { ClaudeCodeAgent } from '../src/agent/claude-code';
import { CopilotCliAgent } from '../src/agent/copilot-cli';
import {
  claudeHookSettings,
  claudeMcpFile,
  claudeToolMatcher,
  copilotMcpFile,
  opencodeMcpContent,
} from '../src/agent/mcp-config';
import { OpenCodeAgent } from '../src/agent/opencode';
import type { AgentInput } from '../src/agent/types';
import type { StepMcp, StepMcpServer } from '../src/mcp';
import { DEFAULTS } from './helpers/defaults';

const stdio: StepMcpServer = {
  name: 'jira',
  kind: 'stdio',
  command: ['uvx', 'mcp-jira', '--read'],
  env: { TOKEN: `\${FACTORY_MCP_JIRA}` },
  tools: ['get.issue', 'search'],
};
const remote: StepMcpServer = {
  name: 'figma',
  kind: 'remote',
  url: 'https://figma.example/mcp',
  headers: { Authorization: `Bearer \${FACTORY_MCP_FIGMA}` },
  tools: null,
};
const mcp: StepMcp = {
  servers: [stdio, remote],
  env: { FACTORY_MCP_JIRA: 's3cret', FACTORY_MCP_FIGMA: 's3cret2' },
  skipped: [],
};
const none: StepMcp = { servers: [], env: {}, skipped: [] };

class Claude extends ClaudeCodeAgent {
  cmd(input: AgentInput) {
    return this.command(input, null);
  }
  files(input: AgentInput) {
    return this.mcpConfig(input);
  }
}
class Copilot extends CopilotCliAgent {
  constructor() {
    super(
      { ...DEFAULTS.copilot, credentialEnv: ['A'] },
      {} as never,
      () => 1,
      () => true,
      { A: 'a' },
    );
  }
  cmd(input: AgentInput) {
    return this.command(input, null);
  }
  files(input: AgentInput) {
    return this.mcpConfig(input);
  }
}
class OpenCode extends OpenCodeAgent {
  constructor() {
    super(
      { ...DEFAULTS.opencode, credentialEnv: ['A'] },
      {} as never,
      () => 1,
      () => true,
      {},
    );
  }
  cmd(input: AgentInput) {
    return this.command(input, null);
  }
}
const inputOf = (m: StepMcp) => ({ step: { maxCostUsd: 1 }, mcp: m }) as unknown as AgentInput;
const claude = new Claude(
  { ...DEFAULTS.claude, credentialEnv: ['A'] },
  {} as never,
  () => 1,
  () => true,
  { A: 'a' },
);
const dec = new TextDecoder();

describe('mcp-config', () => {
  it('R3: gives the Claude file', () => {
    expect(claudeMcpFile([stdio, remote])).toEqual({
      mcpServers: {
        jira: { type: 'stdio', command: 'uvx', args: ['mcp-jira', '--read'], env: { TOKEN: `\${FACTORY_MCP_JIRA}` } },
        figma: {
          type: 'http',
          url: 'https://figma.example/mcp',
          headers: { Authorization: `Bearer \${FACTORY_MCP_FIGMA}` },
        },
      },
    });
    expect(claudeMcpFile([])).toEqual({ mcpServers: {} });
  });

  it('R4: the matcher matches a tool that is not listed only', () => {
    const re = new RegExp(claudeToolMatcher({ name: 'jira', tools: ['get.issue', 'search'] }));
    expect(re.test('mcp__jira__delete')).toBe(true);
    expect(re.test('mcp__jira__get_issue')).toBe(true);
    expect(re.test('mcp__jira__get.issue')).toBe(false);
    expect(re.test('mcp__jira__search')).toBe(false);
    expect(re.test('mcp__jira__search2')).toBe(true);
    expect(re.test('mcp__figma__anything')).toBe(false);
  });

  it('R4: the hook is only for a server with a tool list', () => {
    expect(claudeHookSettings([remote])).toEqual({});
    expect(claudeHookSettings([])).toEqual({});
    const s = claudeHookSettings([stdio, remote]) as { disableAllHooks: boolean; hooks: { PreToolUse: unknown[] } };
    expect(s.disableAllHooks).toBe(false);
    expect(s.hooks.PreToolUse).toHaveLength(1);
    expect(JSON.stringify(s)).toContain('exit 2');
  });

  it('R5: gives the Copilot file', () => {
    expect(copilotMcpFile([stdio, remote])).toEqual({
      mcpServers: {
        jira: {
          type: 'local',
          command: 'uvx',
          args: ['mcp-jira', '--read'],
          env: { TOKEN: `\${FACTORY_MCP_JIRA}` },
          tools: ['get.issue', 'search'],
        },
        figma: {
          type: 'http',
          url: 'https://figma.example/mcp',
          headers: { Authorization: `Bearer \${FACTORY_MCP_FIGMA}` },
          tools: ['*'],
        },
      },
    });
  });

  it('R9, R10: gives the OpenCode content', () => {
    expect(opencodeMcpContent([stdio, remote])).toEqual({
      mcp: {
        jira: {
          type: 'local',
          command: ['uvx', 'mcp-jira', '--read'],
          environment: { TOKEN: '{env:FACTORY_MCP_JIRA}' },
          enabled: true,
        },
        figma: {
          type: 'remote',
          url: 'https://figma.example/mcp',
          headers: { Authorization: 'Bearer {env:FACTORY_MCP_FIGMA}' },
          enabled: true,
        },
      },
      permission: { 'jira_*': 'deny', 'jira_get.issue': 'allow', jira_search: 'allow' },
    });
    expect(opencodeMcpContent([])).toEqual({});
  });
});

describe('the commands with MCP servers', () => {
  it('Claude has the strict options with no server', () => {
    const cmd = claude.cmd(inputOf(none));
    expect(cmd).toContain('--strict-mcp-config');
    expect(cmd.join(' ')).toContain('--mcp-config /work/mcp.json');
    expect(dec.decode(claude.files(inputOf(none))['mcp.json'])).toBe('{"mcpServers":{}}');
    expect(cmd[cmd.indexOf('--settings') + 1]).not.toContain('hooks');
  });

  it('Claude has the hook with servers', () => {
    const cmd = claude.cmd(inputOf(mcp));
    expect(cmd[cmd.indexOf('--settings') + 1]).toContain('PreToolUse');
  });

  it('Copilot has the file option with servers only', () => {
    const copilot = new Copilot();
    expect(copilot.cmd(inputOf(none))).not.toContain('--additional-mcp-config');
    expect(copilot.files(inputOf(none))).toEqual({});
    const cmd = copilot.cmd(inputOf(mcp));
    expect(cmd).toContain('--disable-builtin-mcps');
    expect(cmd[cmd.indexOf('--additional-mcp-config') + 1]).toBe('@/work/copilot-mcp.json');
    expect(cmd[cmd.indexOf('--secret-env-vars') + 1]).toBe('COPILOT_GITHUB_TOKEN,FACTORY_MCP_JIRA,FACTORY_MCP_FIGMA');
  });

  it('OpenCode disables the project config always', () => {
    const o = new OpenCode();
    expect(o.cmd(inputOf(none)).slice(0, 3)).toEqual([
      'env',
      'OPENCODE_DISABLE_PROJECT_CONFIG=1',
      'OPENCODE_CONFIG_CONTENT={"autoupdate":false,"share":"disabled"}',
    ]);
    expect(o.cmd(inputOf(mcp))[2]).toContain('"mcp"');
  });

  it('R11: no command and no file has a secret value', () => {
    const copilot = new Copilot();
    const o = new OpenCode();
    const all = [
      ...claude.cmd(inputOf(mcp)),
      ...copilot.cmd(inputOf(mcp)),
      ...o.cmd(inputOf(mcp)),
      ...Object.values(claude.files(inputOf(mcp))).map((b) => dec.decode(b)),
      ...Object.values(copilot.files(inputOf(mcp))).map((b) => dec.decode(b)),
    ].join('\n');
    expect(all).not.toContain('s3cret');
  });
});
