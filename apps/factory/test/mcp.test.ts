import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseConfigText } from '../src/config';
import { Redactor } from '../src/events/log';
import { mcpVar, NO_MCP, resolveStepMcp } from '../src/mcp';
import { PromptService } from '../src/prompts/service';
import { SecretError } from '../src/secrets';
import { loadMcp } from '../src/temporal/agent-input';

function load(yaml: string) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-mcp-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x' });
}

const head = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
agent: simulated
secrets:
  figma-token: { env: FIGMA_TOKEN }
  jira-a-token: { env: JIRA_A_TOKEN }
`;
const servers = `
mcpServers:
  figma:
    command: [npx, -y, "figma-developer-mcp@0.13.2", --stdio]
    env: { FIGMA_API_KEY: "\${secret:figma-token}" }
    tools: [get_figma_data]
  atlassian:
    url: https://mcp.atlassian.com/v2/mcp
    headers: { Authorization: "Basic \${secret:jira-a-token}" }
  both:
    url: https://example.com/mcp
    headers: { A: "\${secret:figma-token}", B: "\${secret:jira-a-token}" }
    tools: [t]
`;
const repos = (extra = '') =>
  `repositories:\n  - repo: org/app\n    tokenEnv: T\n    mcp: [figma, atlassian, both]\n${extra}`;
const ok = `${head}${servers}${repos()}`;
const ref = (name: string) => `\${${name}}`;
const env = { FIGMA_TOKEN: 'figma-secret-1', JIRA_A_TOKEN: 'jira-secret-2' };

describe('mcpServers in factory.yaml', () => {
  it('loads a stdio and a remote server and the grant', () => {
    const c = load(ok);
    expect(Object.keys(c.mcpServers)).toEqual(['figma', 'atlassian', 'both']);
    expect(c.repositories[0]?.mcp).toEqual(['figma', 'atlassian', 'both']);
  });

  const bad = (text: string, message: RegExp) => expect(() => load(text)).toThrow(message);

  it('rejects a grant of an unknown server', () => {
    bad(
      `${head}${servers}${repos().replace('both]', 'both, jira]')}`,
      /org\/app grants the MCP server "jira", but mcpServers has no such server\./,
    );
  });

  it('rejects an unknown secret and an incorrect reference', () => {
    bad(
      ok.replace('secret:figma-token}" }\n    tools', 'secret:nope}" }\n    tools'),
      /secret "nope" in env FIGMA_API_KEY/,
    );
    bad(
      ok.replace(`Basic ${ref('secret:jira-a-token')}`, `Basic ${ref('secret:jira-a-token').slice(0, -1)}`),
      /not a correct reference/,
    );
    bad(ok.replace(`Basic ${ref('secret:jira-a-token')}`, `Basic ${ref('secret:Bad')}`), /not a correct reference/);
  });

  it('rejects a reserved env name', () => {
    for (const name of ['HOME', 'PATH', 'USER', 'FACTORY_X', 'CLAUDE_CODE_OAUTH_TOKEN']) {
      bad(ok.replace('FIGMA_API_KEY', name), new RegExp(`must not set the variable ${name}`));
    }
  });

  it.each([
    [
      'a server with a command and a url',
      '    tools: [get_figma_data]',
      '    url: https://x.example\n',
      'mcpServers.figma',
    ],
    [
      'a server with no command and no url',
      '    command: [npx, -y, "figma-developer-mcp@0.13.2", --stdio]\n',
      '',
      'mcpServers.figma',
    ],
    [
      'env on a remote server',
      'url: https://mcp.atlassian.com/v2/mcp\n    headers',
      'url: https://x.example\n    env',
      'mcpServers.atlassian',
    ],
    ['a tool two times', 'tools: [get_figma_data]', 'tools: [a, a]', 'mcpServers.figma.tools'],
    ['an ftp url', 'url: https://mcp.atlassian.com/v2/mcp', 'url: ftp://x.example', 'mcpServers.atlassian.url'],
  ])('rejects %s', (_name, from, to, key) => {
    const text = ok.replace(from, to);
    expect(text).not.toBe(ok);
    const r = parseConfigText(text, { FACTORY_DATABASE_URL: 'postgres://x' });
    expect(r.ok ? [] : r.errors.map((e) => e.key)).toEqual([key]);
  });

  const url = 'url: https://mcp.atlassian.com/v2/mcp';
  const command = 'command: [npx, -y, "figma-developer-mcp@0.13.2", --stdio]';
  const figmaTools = 'tools: [get_figma_data]';
  const marked = (line: string) => `${line}\n    readOnly: true`;

  it.each([
    ['a stdio server', [[figmaTools, marked(figmaTools)]], ['mcpServers.figma']],
    ['a remote server', [[url, marked(url)]], ['mcpServers.atlassian']],
    ['the value false', [[url, `${url}\n    readOnly: false`]], ['mcpServers.atlassian']],
    ['a server with no command and no url', [[command, 'readOnly: true']], ['mcpServers.figma']],
    ['a server with a command as a string', [[command, marked('command: npx')]], ['mcpServers.figma']],
    [
      'two servers',
      [
        [figmaTools, marked(figmaTools)],
        [url, marked(url)],
      ],
      ['mcpServers.figma', 'mcpServers.atlassian'],
    ],
  ])('tells that readOnly was removed for %s', (_name, changes, keys) => {
    let text = ok;
    for (const [from = '', to = ''] of changes) {
      expect(text).toContain(from);
      text = text.replace(from, to);
    }
    const r = parseConfigText(text, { FACTORY_DATABASE_URL: 'postgres://x' });
    const errors = r.ok ? [] : r.errors;
    expect(errors.map((e) => e.key)).toEqual(keys);
    for (const e of errors) expect(e.message).toMatch(/`readOnly` was removed/);
  });

  it('rejects steps.<step>.mcp in pipeline of factory.yaml', () => {
    bad(
      `${ok}pipeline:\n  steps:\n    spec: { mcp: [figma] }\n`,
      /steps\.spec\.mcp is permitted only in repositories\[\]\.pipeline and in \.ai-factory\/pipeline\.yaml\./,
    );
  });

  it('checks the step list of a repository pipeline', () => {
    const pipe = (step: string) => repos(`    pipeline:\n      steps:\n        ${step}\n`);
    expect(
      load(`${head}${servers}${pipe('review: { mcp: [] }')}`).repositories[0]?.pipeline?.steps?.review?.mcp,
    ).toEqual([]);
    bad(`${head}${servers}${pipe('code: { mcp: [jira] }')}`, /step code lists the MCP server "jira"/);
    for (const step of ['spec', 'plan', 'triage'])
      expect(() => load(`${head}${servers}${pipe(`${step}: { mcp: [atlassian] }`)}`)).not.toThrow();
  });
});

describe('resolveStepMcp', () => {
  const config = load(ok);
  const repo = config.repositories[0] ?? { mcp: [] };
  const step = (role: string, mcp?: string[]) => ({ role, mcp }) as never;
  const names = (m: ReturnType<typeof resolveStepMcp>) => m.servers.map((s) => s.name);

  it.each(['spec', 'plan', 'triage', 'code', 'review', 'qa'])(
    'gives all servers of the repository to the %s step, also a server with no tools',
    (role) => {
      const m = resolveStepMcp(config, repo, step(role), env);
      expect(names(m)).toEqual(['figma', 'atlassian', 'both']);
      expect(m.servers[1]?.tools).toBeNull();
      expect(m.skipped).toEqual([]);
    },
  );

  it('makes the list smaller, and gives nothing for an empty list', () => {
    expect(names(resolveStepMcp(config, repo, step('code', ['atlassian']), env))).toEqual(['atlassian']);
    expect(resolveStepMcp(config, repo, step('review', []), env)).toEqual(NO_MCP);
  });

  it('skips a listed server that the repository does not grant', () => {
    const m = resolveStepMcp(config, repo, step('code', ['figma', 'gone']), env);
    expect(names(m)).toEqual(['figma']);
    expect(m.skipped).toEqual(['gone']);
  });

  it('replaces a secret reference inside a longer value and shares a secret', () => {
    const m = resolveStepMcp(config, repo, step('code'), env);
    expect(m.servers[1]?.headers).toEqual({ Authorization: `Basic ${ref('FACTORY_MCP_JIRA_A_TOKEN')}` });
    expect(m.servers[0]?.env).toEqual({ FIGMA_API_KEY: ref('FACTORY_MCP_FIGMA_TOKEN') });
    expect(m.env).toEqual({ FACTORY_MCP_FIGMA_TOKEN: 'figma-secret-1', FACTORY_MCP_JIRA_A_TOKEN: 'jira-secret-2' });
    expect(mcpVar('a-b')).toBe('FACTORY_MCP_A_B');
  });

  it('gives a SecretError for a missing variable', () => {
    expect(() => resolveStepMcp(config, repo, step('code'), {})).toThrow(SecretError);
    expect(() => resolveStepMcp(config, repo, step('code'), {})).toThrow(/figma-token/);
  });

  it('hides the values, logs the names, and warns about a skipped server', () => {
    const redactor = new Redactor([]);
    const events: { level: string; text: string }[] = [];
    const emit = ((_: string, e: { level: string; text: string }) => void events.push(e)) as never;
    const agent = { id: 'claude-code', usesWorkspaceInputs: true } as never;
    Object.assign(process.env, env);
    const m = loadMcp(
      { config: { ...config, secrets: config.secrets }, redactor } as never,
      repo as never,
      step('code', ['figma', 'gone']),
      agent,
      emit,
    );
    expect(m.env.FACTORY_MCP_FIGMA_TOKEN).toBe('figma-secret-1');
    expect(events).toEqual([
      expect.objectContaining({ level: 'info', text: expect.stringContaining('figma') }),
      expect.objectContaining({ level: 'warn', text: expect.stringContaining('gone') }),
    ]);
    expect(redactor.redact('x figma-secret-1 y')).not.toContain('figma-secret-1');
  });
});

describe('the prompt', () => {
  it('lists the MCP servers with their tools, and has no line with no servers', async () => {
    const prompts = await PromptService.create();
    const c = {
      role: 'code' as const,
      branch: 'b',
      defaultBranch: 'main',
      round: 0,
      inputs: ['issue.md'],
      specBase: null,
    };
    const text = prompts.render({
      ...c,
      mcp: [
        { name: 'figma', tools: ['get_figma_data', 'x'] },
        { name: 'atlassian', tools: null },
      ],
    }).text;
    expect(text).toContain('MCP servers: figma (get_figma_data, x), atlassian (all tools).');
    expect(prompts.render(c).text).not.toContain('MCP servers');
    expect(prompts.render({ ...c, mcp: [] }).text).not.toContain('MCP servers');
  });
});
