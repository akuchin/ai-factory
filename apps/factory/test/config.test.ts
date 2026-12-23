import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Redactor } from '../src/events/log';
import { RESTART_KEYS, agentFor, loadConfig, parseConfigText, repoLanguages } from '../src/config';
import { AGENT_BASE_IMAGE, DEFAULTS } from './helpers/defaults';

function load(yaml: string, extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-config-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x', ...extraEnv });
}

const base = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
agent: simulated
environments:
  akamai-tools:
    image: factory/agent-akamai:1
    volumes: [{ name: factory-cache-akamai, path: /cache }]
`;

describe('loadConfig', () => {
  const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
  const defaults = {
    claude: {
      models: { 'x-strong': 'fable', strong: 'opus', base: 'sonnet', light: 'haiku' },
      credentialEnv: ['CLAUDE_CODE_OAUTH_TOKEN'],
      image: AGENT_BASE_IMAGE,
      tools: { 'aqua:anthropics/claude-code': '2.1.323' },
    },
    github: { write: false, branchLabelPrefix: 'base:', apps: {} },
    simulation: { stepSeconds: 12 },
    temporal: { namespace: 'default', taskQueue: 'factory', uiUrl: 'http://localhost:8233' },
  };

  it('gives the defaults of the settings blocks that factory.yaml does not have', () => {
    const config = load(`${base}${oneRepo}`);
    expect(config.claude).toEqual({ 'claude-code': defaults.claude });
    expect(config.copilot).toEqual({
      'copilot-cli': {
        ...defaults.claude,
        models: config.copilot['copilot-cli']?.models,
        credentialEnv: ['COPILOT_GITHUB_TOKEN'],
        tools: { 'aqua:github/copilot-cli': '1.0.112' },
      },
    });
    expect(Object.keys(config.copilot['copilot-cli']?.models ?? {}).sort()).toEqual(
      Object.keys(defaults.claude.models).sort(),
    );
    expect(config.github).toEqual(defaults.github);
    expect(config.simulation).toEqual(defaults.simulation);
    expect(config.temporal).toEqual(defaults.temporal);
  });

  it('fills the other fields of a block that has only some fields', () => {
    const config = load(
      `${base}claude: { claude-code: { image: 'custom:1' } }\ntemporal: { namespace: n }\n${oneRepo}`,
    );
    expect(config.claude['claude-code']).toEqual({ ...defaults.claude, image: 'custom:1' });
    expect(config.temporal).toEqual({ ...defaults.temporal, namespace: 'n' });
  });

  it('keeps the run logs in a file by default and rejects azure-blob with no account or container', () => {
    expect(load(`${base}${oneRepo}`).runLogs).toEqual({ store: 'file' });
    expect(RESTART_KEYS).toContain('runLogs');
    const azure = 'runLogs:\n  store: azure-blob\n';
    expect(() => load(`${base}${azure}${oneRepo}`)).toThrow(/runLogs.azureBlob/);
    expect(() => load(`${base}${azure}  azureBlob: { account: a, container: '' }\n${oneRepo}`)).toThrow(
      /runLogs.azureBlob/,
    );
    expect(load(`${base}${azure}  azureBlob: { account: a, container: c }\n${oneRepo}`).runLogs).toEqual({
      store: 'azure-blob',
      azureBlob: { account: 'a', container: 'c' },
    });
  });

  it('accepts the name of a configured agent only', () => {
    const runner = 'runners:\n  - { name: d, type: docker }\n';
    expect(load(`${base.replace('agent: simulated', 'agent: claude-code')}${runner}${oneRepo}`).agent).toBe(
      'claude-code',
    );
    expect(() => load(`${base.replace('agent: simulated', 'agent: other')}${oneRepo}`)).toThrow();
  });

  it('keeps the Git author of a repository', () => {
    const config = load(`${base}
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: akamai-tools
    gitAuthor: { name: Work Name, email: work@example.com }
`);
    expect(config.repositories[0]?.gitAuthor).toBeUndefined();
    expect(config.repositories[1]?.gitAuthor).toEqual({ name: 'Work Name', email: 'work@example.com' });
    expect(config.secretEnvNames).toContain('TWO_TOKEN');
  });

  it('gives the Claude Code model of each level and keeps the defaults of the other levels', () => {
    const repos = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    expect(load(`${base}${repos}`).claude['claude-code']?.models).toEqual({
      'x-strong': 'fable',
      strong: 'opus',
      base: 'sonnet',
      light: 'haiku',
    });
    const config = load(`${base}claude:\n  claude-code:\n    models:\n      base: claude-sonnet-5-5\n${repos}`);
    expect(config.claude['claude-code']?.models).toMatchObject({ strong: 'opus', base: 'claude-sonnet-5-5' });
    expect(() => load(`${base}claude:\n  claude-code:\n    model: opus\n${repos}`)).toThrow(/model/);
    expect(() => load(`${base}claude:\n  claude-code:\n    models:\n      medium: opus\n${repos}`)).toThrow(
      /not correct/,
    );
  });

  it('accepts agent opencode and a strict opencode section', () => {
    const repos = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const runner = 'runners:\n  - { name: d, type: docker }\n';
    expect(load(`${base.replace('agent: simulated', 'agent: opencode')}${runner}${repos}`).agent).toBe('opencode');
    expect(
      load(`${base}opencode:\n  opencode:\n    models:\n      base: openai/gpt-6\n${repos}`).opencode.opencode?.models
        .base,
    ).toBe('openai/gpt-6');
    expect(() => load(`${base}opencode:\n  opencode:\n    model: x\n${repos}`)).toThrow(/model/);
  });

  it('gives the Copilot CLI model of each level, and hides its token in the log', () => {
    const repos = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    expect(load(`${base}${repos}`).copilot['copilot-cli']?.models).toEqual({
      'x-strong': 'claude-opus-5.5',
      strong: 'claude-opus-5.5',
      base: 'claude-sonnet-5.5',
      light: 'claude-haiku-5.5',
    });
    const config = load(
      `${base}copilot:\n  copilot-cli:\n    models:\n      base: gpt-6.1-sol\n    credentialEnv: [MY_COPILOT_TOKEN]\n${repos}`,
    );
    expect(config.copilot['copilot-cli']?.models).toMatchObject({ strong: 'claude-opus-5.5', base: 'gpt-6.1-sol' });
    expect(config.secretEnvNames).toContain('MY_COPILOT_TOKEN');
    expect(() => load(`${base}copilot:\n  copilot-cli:\n    model: x\n${repos}`)).toThrow(/model/);
    expect(() => load(`${base.replace('agent: simulated', 'agent: copilot-cli')}${repos}`)).toThrow(
      /"copilot-cli" needs a runner/,
    );
  });

  it('gives a repository its own agent, and the agent of the factory to the other repositories', () => {
    const docker = 'runners:\n  - { name: local-docker, type: docker }\n';
    const config = load(`${base}${docker}
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
  - repo: org/two
    tokenEnv: TWO_TOKEN
    agent: copilot-cli
`);
    expect(config.agent).toBe('simulated');
    expect(agentFor(config, config.repositories[0]!)).toBe('simulated');
    expect(agentFor(config, config.repositories[1]!)).toBe('copilot-cli');
    expect(() =>
      load(`${base}repositories:\n  - repo: org/two\n    tokenEnv: TWO_TOKEN\n    agent: copilot-cli\n`),
    ).toThrow(/"copilot-cli" needs a runner/);
    expect(() => load(`${base}repositories:\n  - repo: org/two\n    tokenEnv: TWO_TOKEN\n    agent: codex\n`)).toThrow(
      /not correct/,
    );
  });

  it('rejects a Git author with no valid email', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    gitAuthor: { name: Work Name, email: not-an-email }
`),
    ).toThrow(/not correct/);
  });

  it('accepts an owner with "_" and rejects a repository with no owner', () => {
    const repo = (name: string) => `${base}\nrepositories:\n  - repo: ${name}\n    tokenEnv: ONE_TOKEN\n`;
    expect(load(repo('user_corp/one')).repositories[0]?.repo).toBe('user_corp/one');
    expect(() => load(repo('one'))).toThrow(/owner\/name/);
  });

  it('checks the commit message pattern', () => {
    const repo = (pattern: string) =>
      `${base}\nrepositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n    commitMessage:\n      pattern: '${pattern}'\n`;
    expect(load(repo('^(?i)(TECH|CI)\\b.*')).repositories[0]?.commitMessage.pattern).toBe('^(?i)(TECH|CI)\\b.*');
    expect(() => load(repo('^TECH'))).toThrow(/repositories\[0\]\.commitMessage\.pattern.*no capture group/);
    expect(() => load(repo('^(TECH'))).toThrow(/repositories\[0\]\.commitMessage\.pattern.*does not compile/);
    expect(
      load(`${base}\nrepositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n`).repositories[0]?.commitMessage
        .pattern,
    ).toBeUndefined();
  });

  it('reads the "with" repositories with their defaults', () => {
    const config = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - org/tools
      - { repo: org/sandboxes, path: sbx, tokenEnv: SBX_TOKEN }
`);
    expect(config.repositories[0]?.with).toEqual([
      {
        repo: 'org/tools',
        branch: null,
        path: 'tools',
        description: null,
        always: false,
        auth: { kind: 'token', tokenEnv: 'MAIN_TOKEN' },
      },
      {
        repo: 'org/sandboxes',
        branch: null,
        path: 'sbx',
        description: null,
        always: false,
        auth: { kind: 'token', tokenEnv: 'SBX_TOKEN' },
      },
    ]);
    expect(config.secretEnvNames).toEqual(expect.arrayContaining(['MAIN_TOKEN', 'SBX_TOKEN']));
  });

  describe('GitHub access of each repository', () => {
    const apps = `
github:
  apps:
    personal: { appIdEnv: PERSONAL_APP_ID, privateKeyEnv: PERSONAL_APP_KEY }
`;
    const app = { kind: 'app', app: 'personal', appIdEnv: 'PERSONAL_APP_ID', privateKeyEnv: 'PERSONAL_APP_KEY' };

    it('selects an App or a token for each repository and each "with" repository', () => {
      const config = load(`${base}${apps}
repositories:
  - repo: org/main
    app: personal
    with:
      - org/tools
      - { repo: org/other, tokenEnv: OTHER_TOKEN }
  - repo: org/old
    tokenEnv: OLD_TOKEN
`);
      const [main, old] = config.repositories;
      expect(main?.auth).toEqual(app);
      expect(main?.with.map((w) => w.auth)).toEqual([app, { kind: 'token', tokenEnv: 'OTHER_TOKEN' }]);
      expect(old?.auth).toEqual({ kind: 'token', tokenEnv: 'OLD_TOKEN' });
      expect(config.secretEnvNames).toEqual(expect.arrayContaining(['PERSONAL_APP_KEY', 'OTHER_TOKEN', 'OLD_TOKEN']));
      expect(config.secretEnvNames).not.toContain('PERSONAL_APP_ID');
    });

    it('refuses an unknown App, both kinds of access, and no access', () => {
      expect(() => load(`${base}${apps}repositories:\n  - repo: org/one\n    app: work\n`)).toThrow(
        /uses the app "work", but github.apps has no such app/,
      );
      expect(() =>
        load(`${base}${apps}repositories:\n  - repo: org/one\n    app: personal\n    tokenEnv: ONE_TOKEN\n`),
      ).toThrow(/has "tokenEnv" and "app"/);
      expect(() => load(`${base}repositories:\n  - repo: org/one\n`)).toThrow(/has no GitHub access/);
      expect(() =>
        load(
          `${base}repositories:\n  - repo: org/one\n    tokenEnv: T\n    with:\n      - { repo: org/two, app: x }\n`,
        ),
      ).toThrow(/org\/two uses the app "x"/);
    });
  });

  it.each([
    ['the main repository', '[org/main]', /own "with" list/],
    ['a repository two times', '[org/tools, org/tools]', /two times/],
    ['two repositories in one folder', '[org/tools, { repo: other/tools }]', /use the folder "tools"/],
    ['a reserved folder', '[{ repo: org/tools, path: .github }]', /not correct/],
    ['the folder .ai-factory', '[{ repo: org/tools, path: .ai-factory }]', /not correct/],
    ['the folder .git', '[{ repo: org/tools, path: .git }]', /not correct/],
    ['a path with a slash', '[{ repo: org/tools, path: a/b }]', /not correct/],
    ['an unknown key', '[{ repo: org/tools, write: true }]', /not correct/],
  ])('rejects %s in "with"', (_name, list, error) => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with: ${list}
`),
    ).toThrow(error);
  });

  it('R7: reads the branch of a with repository', () => {
    const config = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - org/a@develop
      - { repo: org/b, branch: release/1.2 }
      - org/c
`);
    expect(config.repositories[0]?.with.map((w) => [w.repo, w.branch])).toEqual([
      ['org/a', 'develop'],
      ['org/b', 'release/1.2'],
      ['org/c', null],
    ]);
  });

  it.each(['org/a@', 'org/a@a..b', 'org/a@a b', '{ repo: org/a, branch: "" }', '{ repo: org/a, branch: a..b }'])(
    'R7: rejects the with item %s',
    (item) => {
      const entry = item.startsWith('{') ? item : `"${item}"`;
      expect(() =>
        load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with: [${entry}]
`),
      ).toThrow();
    },
  );

  it('reads description and always of a with repository', () => {
    const config = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - org/a
      - { repo: org/b, path: bee }
      - { repo: org/c, description: Shared types, always: true }
`);
    expect(config.repositories[0]?.with.map((w) => [w.path, w.description, w.always])).toEqual([
      ['a', null, false],
      ['bee', null, false],
      ['c', 'Shared types', true],
    ]);
  });

  it('rejects an empty description of a with repository', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - { repo: org/a, description: "" }
`),
    ).toThrow();
  });

  it('rejects a repository that is in two places', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with: [org/tools]
  - repo: org/tools
    tokenEnv: MAIN_TOKEN
`),
    ).toThrow(/org\/tools is in "with" of org\/main and also a repository. Both give the branches factory\/<issue>/);
  });

  it('accepts a repository in two places with different branch prefixes', () => {
    const c = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    branchPrefix: factory/ng
    with: [org/tools]
  - repo: org/tools
    tokenEnv: MAIN_TOKEN
`);
    expect(c.repositories.map((r) => r.branchPrefix)).toEqual(['factory/ng', 'factory']);
  });

  it('rejects a repository in two places with the same branch prefix', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    branchPrefix: ai-factory
    with: [org/tools]
  - repo: org/tools
    tokenEnv: MAIN_TOKEN
    branchPrefix: ai-factory
`),
    ).toThrow(/Both give the branches ai-factory\/<issue>/);
  });

  it.each(['12', 'factory/12', 'Factory', 'factory/', '/factory', 'a//b', 'factory/epic-1', 'a..b'])(
    'rejects the branch prefix %s',
    (prefix) => {
      expect(() =>
        load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    branchPrefix: "${prefix}"
`),
      ).toThrow();
    },
  );

  it.each(['factory', 'factory/ng', 'ai-factory', 'whatever/any'])('accepts the branch prefix %s', (prefix) => {
    const c = load(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    branchPrefix: "${prefix}"
`);
    expect(c.repositories[0]?.branchPrefix).toBe(prefix);
  });

  it('rejects an environment that does not exist', () => {
    expect(() =>
      load(`${base}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: missing
`),
    ).toThrow(/environment "missing" of org\/two does not exist/);
  });

  it('reads the name, the tools, and the plain variables of an environment of a repository', () => {
    const config = load(`${base}
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
    environment: akamai-tools
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment:
      name: akamai-tools
      tools: { node: "24" }
      env: { UV_CACHE_DIR: /cache/uv }
`);
    expect(config.repositories[0]?.environment).toBe('akamai-tools');
    expect(config.repositories[0]?.environmentOverride).toBeUndefined();
    expect(config.repositories[1]?.environment).toBe('akamai-tools');
    expect(config.repositories[1]?.environmentOverride).toEqual({
      tools: { node: '24' },
      env: { UV_CACHE_DIR: '/cache/uv' },
    });
  });

  it.each([
    ['a secret value', 'env: { TOKEN: { secret: api-token } }', /cannot add a secret/],
    ['a reserved variable', 'env: { PATH: /x }', /must not set the variable PATH/],
    ['a secret variable of the template', 'env: { API_TOKEN: plain }', /secret of the environment "tools"/],
    ['an unknown key', 'image: other:1', /Unrecognized key: "image"/],
    ['a missing template', 'name: nope', /environment "nope" of org\/two does not exist/],
  ])('rejects an environment of a repository with %s', (_, line, error) => {
    expect(() =>
      load(`publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
secrets:
  api-token: { env: API_TOKEN }
environments:
  tools:
    image: factory/agent:1
    env: { API_TOKEN: { secret: api-token } }
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment:
      ${line.startsWith('name:') ? line : `name: tools\n      ${line}`}
`),
    ).toThrow(error);
  });

  it('reads the secrets and the grants of an environment', () => {
    const config = load(`publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
secrets:
  akamai-edgerc: { file: ~/.secrets/.edgerc }
  api-token: { env: API_TOKEN }
environments:
  akamai-tools:
    image: factory/agent-akamai:1
    files: [{ secret: akamai-edgerc, path: /home/agent/.edgerc }]
    env: { API_TOKEN: { secret: api-token } }
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: akamai-tools
`);
    expect(config.environments['akamai-tools']?.files).toEqual([
      { secret: 'akamai-edgerc', path: '/home/agent/.edgerc' },
    ]);
    expect(config.secretEnvNames).toContain('API_TOKEN');
  });

  it.each([
    ['a secret that does not exist', 'files: [{ secret: missing, path: /home/agent/x }]', /uses the secret "missing"/],
    ['a path in /work', 'files: [{ secret: edgerc, path: /work/repo/.edgerc }]', /\/work belongs to the factory/],
    ['a relative path', 'files: [{ secret: edgerc, path: home/.edgerc }]', /absolute path/],
    ['a path with ".."', 'files: [{ secret: edgerc, path: /home/agent/../x }]', /path of a file/],
    ['a quote in the path', `files: [{ secret: edgerc, path: "/home/agent/a'b" }]`, /absolute path/],
    [
      'a variable of the factory',
      'env: { FACTORY_STEP: { secret: edgerc } }',
      /must not set the variable FACTORY_STEP/,
    ],
    ['the model token', 'env: { CLAUDE_CODE_OAUTH_TOKEN: { secret: edgerc } }', /must not set the variable/],
    ['an OpenCode key', 'env: { OPENAI_API_KEY: { secret: edgerc } }', /must not set the variable/],
    ['the Copilot token', 'env: { COPILOT_GITHUB_TOKEN: { secret: edgerc } }', /must not set the variable/],
  ])('rejects %s', (_name, line, error) => {
    expect(() =>
      load(`publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
secrets:
  edgerc: { file: /secrets/.edgerc }
environments:
  akamai-tools:
    image: factory/agent-akamai:1
    ${line}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
`),
    ).toThrow(error);
  });

  it.each(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'])(
    'rejects %s in an environment when claude.credentialEnv is changed',
    (name) => {
      expect(() =>
        load(`publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
claude: { claude-code: { credentialEnv: [MY_TOKEN] } }
secrets:
  edgerc: { file: /secrets/.edgerc }
environments:
  akamai-tools:
    image: factory/agent-akamai:1
    env: { ${name}: { secret: edgerc } }
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
`),
      ).toThrow(/must not set the variable/);
    },
  );

  it('has the agent credential variables in secretEnvNames, without duplicates', () => {
    const names = load(`${base}${oneRepo}`).secretEnvNames;
    expect(names).toEqual(
      expect.arrayContaining(['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'COPILOT_GITHUB_TOKEN']),
    );
    expect(names).toEqual(expect.arrayContaining(DEFAULTS.opencode.credentialEnv));
    expect(new Set(names).size).toBe(names.length);
  });

  describe('runner power', () => {
    const runner = (extra: string, type = 'docker') =>
      `${base}${oneRepo}runners:\n  - name: r1\n    type: ${type}\n${extra}`;
    const power = (body: string) =>
      `    power:\n      provider: azure-vm\n      resourceGroup: rg\n      vm: vm1\n${body}`;

    it('parses power and sets idleMinutes to 15', () => {
      expect(load(runner(power(''))).runners[0]?.power).toEqual({
        provider: 'azure-vm',
        resourceGroup: 'rg',
        vm: 'vm1',
        idleMinutes: 15,
        pollSeconds: 2,
        startMinutes: 5,
        stopMinutes: 10,
      });
    });

    it('lets a runner override stopMinutes', () => {
      expect(load(runner(power('      stopMinutes: 3\n'))).runners[0]?.power).toMatchObject({ stopMinutes: 3 });
      expect(() => load(runner(power('      stopMinutes: 0\n')))).toThrow();
    });

    it('refuses another provider, an unknown key, and idleMinutes 0', () => {
      expect(() => load(runner('    power:\n      provider: gcp-vm\n'))).toThrow(/provider/);
      expect(() => load(runner(power('      extra: 1\n')))).toThrow();
      expect(() => load(runner(power('      idleMinutes: 0\n')))).toThrow();
    });

    it('refuses power on a simulated runner', () => {
      expect(() => load(runner(power(''), 'simulated'))).toThrow(
        'the runner "r1" has "power", but only a runner of the type "docker" can have it.',
      );
    });

    it('keeps a runner with no power as before', () => {
      expect(load(runner('')).runners[0]).not.toHaveProperty('power');
    });

    it('hides the Azure variables only when a runner uses azure-vm', () => {
      const names = ['AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_SUBSCRIPTION_ID'];
      const config = load(runner(power('')));
      expect(config.secretEnvNames).toEqual(expect.arrayContaining(names));
      for (const n of names) expect(load(runner('')).secretEnvNames).not.toContain(n);
      const text = new Redactor(config.secretEnvNames, { AZURE_CLIENT_SECRET: 'super-secret-1' }).redact(
        'x super-secret-1 y',
      );
      expect(text).toBe('x *** y');
    });
  });

  describe('access', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const provider = (id: string, extra = '') =>
      `  - { id: ${id}, name: N, issuer: 'https://kc.example.com/realms/f', clientId: c, clientSecretEnv: ${id.toUpperCase()}_SECRET, rolesClaims: [roles]${extra} }\n`;
    const secrets = { KC_SECRET: 's1', AUTH0_SECRET: 's2', FACTORY_SESSION_KEY: 'ab'.repeat(32) };

    it('gives empty access when factory.yaml has no new keys', () => {
      const config = load(`${base}${oneRepo}`);
      expect(config.authProviders).toEqual([]);
      expect(config.admins).toEqual([]);
      expect(config.repositories[0]?.access).toEqual({ viewers: [], approvers: [] });
    });

    it('normalizes role values to lists', () => {
      const yaml = `${base}authProviders:
  - { id: kc, name: K, issuer: 'https://kc.example.com/realms/f', clientId: c, clientSecretEnv: KC_SECRET, rolesClaims: [roles, [resource_access, ai-factory, roles]] }
${provider('auth0').replace('[roles]', "['https://ai-factory/roles']")}admins: root
repositories:
  - repo: org/one
    tokenEnv: ONE_TOKEN
    access: { viewers: reader, approvers: [lead, boss] }
`;
      const config = load(yaml, secrets);
      expect(config.admins).toEqual(['root']);
      expect(config.repositories[0]?.access).toEqual({ viewers: ['reader'], approvers: ['lead', 'boss'] });
      expect(config.authProviders.map((p) => p.rolesClaims)).toEqual([
        ['roles', ['resource_access', 'ai-factory', 'roles']],
        ['https://ai-factory/roles'],
      ]);
    });

    it('stops for a duplicate provider id', () => {
      expect(() => load(`${base}authProviders:\n${provider('kc')}${provider('kc')}${oneRepo}`, secrets)).toThrow(
        /"kc"/,
      );
    });

    it('stops for a missing or empty secret variable and names the provider and the variable', () => {
      const yaml = `${base}authProviders:\n${provider('kc')}${oneRepo}`;
      expect(() => load(yaml)).toThrow(/"kc".*KC_SECRET/);
      expect(() => load(yaml, { KC_SECRET: '' })).toThrow(/KC_SECRET/);
    });

    it('hides the secret variable and keeps only its name', () => {
      const config = load(`${base}authProviders:\n${provider('kc')}${oneRepo}`, secrets);
      expect(config.secretEnvNames).toContain('KC_SECRET');
      expect(JSON.stringify(config)).not.toContain('s1');
    });

    it('needs a valid FACTORY_SESSION_KEY only with providers (R1)', () => {
      const yaml = `${base}authProviders:\n${provider('kc')}${oneRepo}`;
      const { FACTORY_SESSION_KEY: _key, ...noKey } = secrets;
      for (const env of [
        noKey,
        { ...noKey, FACTORY_SESSION_KEY: 'abcd' },
        { ...noKey, FACTORY_SESSION_KEY: 'zz'.repeat(32) },
      ]) {
        expect(() => load(yaml, env)).toThrow(/FACTORY_SESSION_KEY.*openssl rand -hex 32/);
      }
      const config = load(yaml, secrets);
      expect(config.sessionKey).toBe('ab'.repeat(32));
      expect(config.secretEnvNames).toContain('FACTORY_SESSION_KEY');
      const none = load(`${base}${oneRepo}`);
      expect(none.sessionKey).toBeNull();
      expect(none.secretEnvNames).not.toContain('FACTORY_SESSION_KEY');
    });

    it('needs a login when publicUrl is not a loopback address', () => {
      const at = (url: string) => base.replace('http://localhost:8080', url);
      for (const url of ['https://factory.example.com', 'http://10.0.0.5:8080', 'http://0.0.0.0:8080']) {
        expect(() => load(`${at(url)}${oneRepo}`)).toThrow(/authProviders: publicUrl .* needs a login/);
        expect(load(`${at(url)}authProviders:\n${provider('kc')}${oneRepo}`, secrets).publicUrl).toBe(url);
      }
      for (const url of [
        'http://localhost:8080',
        'http://127.0.0.1:18080',
        'http://[::1]:8080',
        'http://f.localhost',
      ]) {
        expect(load(`${at(url)}${oneRepo}`).authProviders).toEqual([]);
      }
    });

    const idToken = (extra = '') =>
      `  - { id: vpn, name: N, issuer: 'https://kc.example.com/realms/f', clientId: c, flow: id-token, authorizationEndpoint: 'https://kc.example.com/auth', jwksFile: kc.json, rolesClaims: [roles]${extra} }\n`;

    it('gives the flow code to a provider with no flow (R1)', () => {
      const config = load(`${base}authProviders:\n${provider('kc')}${oneRepo}`, secrets);
      expect(config.authProviders[0]?.flow).toBe('code');
    });

    it('needs no environment variable for an id-token provider (R4)', () => {
      const config = load(`${base}authProviders:\n${idToken()}${oneRepo}`, { FACTORY_SESSION_KEY: 'ab'.repeat(32) });
      expect(config.authProviders[0]).toMatchObject({ flow: 'id-token', jwksFile: 'kc.json' });
      expect(config.secretEnvNames).toEqual(expect.not.arrayContaining(['KC_SECRET', 'VPN_SECRET']));
    });

    it('names the key of a wrong id-token provider (R2, R3)', () => {
      const env = { FACTORY_SESSION_KEY: 'ab'.repeat(32) };
      const bad = (providers: string) => () => load(`${base}authProviders:\n${providers}${oneRepo}`, env);
      expect(bad(idToken(', clientSecretEnv: X'))).toThrow(/authProviders\.0.*clientSecretEnv/s);
      expect(bad(idToken().replace(', jwksFile: kc.json', ''))).toThrow(/authProviders\.0.*jwksFile/s);
      expect(bad(idToken().replace(", authorizationEndpoint: 'https://kc.example.com/auth'", ''))).toThrow(
        /authProviders\.0.*authorizationEndpoint/s,
      );
      expect(bad(provider('kc', ', jwksFile: kc.json'))).toThrow(/authProviders\.0.*jwksFile/s);
    });

    it('refuses a wrong provider or access', () => {
      const bad =
        (providers: string, repo = oneRepo) =>
        () =>
          load(`${base}authProviders:\n${providers}${repo}`, secrets);
      expect(bad(provider('kc').replace('[roles]', '[]'))).toThrow();
      expect(bad(provider('kc', ', extra: 1'))).toThrow();
      expect(bad(provider('none').replace('NONE_SECRET', 'KC_SECRET'))).toThrow();
      expect(bad('', `${oneRepo}    access: { other: x }\n`)).toThrow();
    });
  });
});

describe('parseConfigText', () => {
  const env = { FACTORY_DATABASE_URL: 'postgres://x' };
  const repo = (n: number, extra = '') => `  - { repo: org/r${n}, tokenEnv: T${n}${extra} }\n`;
  const keys = (text: string) => {
    const r = parseConfigText(text, env);
    return r.ok ? [] : r.errors.map((e) => e.key);
  };

  it('gives one error with an empty key for a YAML error or a text that is not a map', () => {
    for (const text of ['a: [', '- x\n', 'just text']) {
      const r = parseConfigText(text, env);
      expect(r).toMatchObject({ ok: false });
      expect(!r.ok && r.errors.map((e) => e.key)).toEqual(['']);
    }
  });

  describe('docsUrl', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const errorKeys = (text: string) => {
      const r = parseConfigText(`${base}${oneRepo}${text}`, {});
      return r.ok ? [] : r.errors.map((e) => e.key);
    };
    it('has the default, null, and a custom address', () => {
      expect(load(`${base}${oneRepo}`).docsUrl).toBe('https://ai-factory.kuca.dev/docs/');
      expect(load(`${base}${oneRepo}docsUrl: null\n`).docsUrl).toBeNull();
      expect(load(`${base}${oneRepo}docsUrl: https://docs.example.com/\n`).docsUrl).toBe('https://docs.example.com/');
    });
    it('refuses a wrong address', () => {
      expect(errorKeys('docsUrl: not a url\n')).toContain('docsUrl');
      expect(errorKeys('docsUrl: "javascript:alert(1)"\n')).toContain('docsUrl');
    });
  });

  describe('notifications.email', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const block = (smtp: string) =>
      `${base}${oneRepo}notifications:\n  email:\n    from: factory@example.com\n    smtp:\n${smtp}`;
    const errorKeys = (text: string) => {
      const r = parseConfigText(text, env);
      return r.ok ? [] : r.errors.map((e) => e.key);
    };

    it('T6: starts with no block, and the block is off', () => {
      expect(load(`${base}${oneRepo}`).notifications?.email).toBeUndefined();
    });

    it('R1: gives the port and secure defaults only when the block is set, and keeps the own values', () => {
      const config = load(block('      host: smtp.example.com\n'));
      expect(config.notifications?.email?.smtp).toEqual({ host: 'smtp.example.com', port: 587, secure: false });
      const own = load(block('      host: h\n      port: 465\n      secure: true\n'));
      expect(own.notifications?.email?.smtp).toMatchObject({ port: 465, secure: true });
    });

    it('T12: refuses userEnv with no passwordEnv, a wrong port, and a missing host', () => {
      expect(errorKeys(block('      host: h\n      userEnv: SMTP_USER\n'))).toContain(
        'notifications.email.smtp.userEnv',
      );
      expect(errorKeys(block('      host: h\n      passwordEnv: SMTP_PASSWORD\n'))).toContain(
        'notifications.email.smtp.userEnv',
      );
      expect(errorKeys(block('      host: h\n      port: 70000\n'))).toContain('notifications.email.smtp.port');
      expect(errorKeys(block('      port: 25\n'))).toContain('notifications.email.smtp.host');
    });

    it('R3: hides the values of the user and password variables', () => {
      const config = load(block('      host: h\n      userEnv: SMTP_USER\n      passwordEnv: SMTP_PASSWORD\n'));
      expect(config.secretEnvNames).toEqual(expect.arrayContaining(['SMTP_USER', 'SMTP_PASSWORD']));
    });
  });

  it('gives the key of each schema issue', () => {
    const text = `gitAuthor: { name: F, email: f@example.com }\nrepositories:\n${repo(0)}${repo(1)}  - { repo: org/r2, tokenEnv: T2, label: 5 }\n`;
    const r = parseConfigText(text, env);
    expect(r.ok).toBe(false);
    const errors = r.ok ? [] : r.errors;
    expect(errors.find((e) => e.key === 'publicUrl')?.message).toContain('set this value in factory.yaml');
    expect(errors.map((e) => e.key)).toContain('repositories.2.label');
    expect(keys('publicUrl: http://x\ndefaults: { other: {} }\n').some((k) => k.startsWith('defaults'))).toBe(true);
  });

  it('collects the errors of all items', () => {
    const text = `${base}repositories:\n${repo(0, ', environment: nope')}${repo(1, ', environment: nope')}`;
    expect(keys(text)).toEqual(['repositories.0.environment', 'repositories.1.environment']);
  });

  it('gives a repository pipeline above pipelineLimits an error with a key', () => {
    const text = `${base}pipelineLimits: { steps: { code: { maxCostUsd: 4 } } }\nrepositories:\n${repo(0)}`;
    const r = parseConfigText(text, env);
    expect(r.ok).toBe(false);
    const e = r.ok ? undefined : r.errors.find((x) => x.key === 'repositories.0.pipeline');
    expect(e?.message).toContain('steps.code.maxCostUsd is 5 (limit 4)');
  });

  it('makes loadConfig throw one error with a line for each error', () => {
    const text = `${base}repositories:\n${repo(0, ', environment: nope')}${repo(1, ', environment: nope')}`;
    let message = '';
    try {
      load(text);
    } catch (err) {
      message = (err as Error).message;
    }
    const lines = message.split('\n');
    expect(lines[0]).toMatch(/^The configuration file .*factory\.yaml is not correct:$/);
    expect(lines.slice(1)).toEqual([
      'repositories.0.environment: the environment "nope" of org/r0 does not exist.',
      'repositories.1.environment: the environment "nope" of org/r1 does not exist.',
    ]);
  });
});

describe('review languages', () => {
  const env = { FACTORY_DATABASE_URL: 'postgres://x' };
  const text = (global: string, repoLine = '') =>
    `${base}${global ? `translation: { languages: ${global} }\n` : ''}repositories:\n  - { repo: org/r0, tokenEnv: T0${repoLine} }\n`;
  const parsed = (t: string) => parseConfigText(t, env);
  const keys = (t: string) => {
    const r = parsed(t);
    return r.ok ? [] : r.errors.map((e) => e.key);
  };

  it('has no review language by default, and a repository list replaces the global list', () => {
    const none = parsed(text(''));
    expect(none.ok && none.config.translation.languages).toEqual([]);
    expect(none.ok && repoLanguages(none.config, 'org/r0')).toEqual([]);
    const r = parsed(text('[ru]'));
    expect(r.ok && r.config.translation.languages).toEqual(['ru']);
    const own = parsed(text('[ru]', ', translation: { languages: [it] }'));
    expect(own.ok && own.config.translation.languages).toEqual(['ru']);
    expect(own.ok && repoLanguages(own.config, 'org/r0')).toEqual(['it']);
    expect(r.ok && repoLanguages(r.config, 'org/r0')).toEqual(['ru']);
  });

  it('accepts an empty list', () => {
    const r = parsed(text('[]', ', translation: { languages: [] }'));
    expect(r.ok).toBe(true);
    expect(r.ok && repoLanguages(r.config, 'org/r0')).toEqual([]);
  });

  it('gives an error with the key of a bad item, en, or a duplicate', () => {
    expect(keys(text('[EN]'))).toEqual(['translation.languages.0']);
    expect(keys(text('[en]'))).toEqual(['translation.languages.0']);
    expect(keys(text('[rus]'))).toEqual(['translation.languages.0']);
    expect(keys(text('[it, it]'))).toEqual(['translation.languages.1']);
    expect(keys(text('[ru]', ', translation: { languages: [it, de, it] }'))).toEqual([
      'repositories.0.translation.languages.2',
    ]);
  });

  it('gives an error for an unknown key in the translation of a repository', () => {
    expect(keys(text('[ru]', ', translation: { languages: [it], level: light }'))).toEqual([
      'repositories.0.translation',
    ]);
  });
});

describe('Jira settings', () => {
  const site =
    'jira:\n  sites:\n    example: { url: https://example.atlassian.net, emailEnv: JIRA_EMAIL, tokenEnv: JIRA_TOKEN }\n';
  const repo = (extra: string, authors = 'any') =>
    `  - repo: org/one\n    tokenEnv: ONE_TOKEN\n    authors: ${authors}\n    jira: { site: example, project: PROJ${extra} }\n`;
  const parse = (repos: string, sites = site) =>
    parseConfigText(`${base}${sites}repositories:\n${repos}`, { FACTORY_DATABASE_URL: 'postgres://x' });
  const keys = (repos: string, sites = site) => {
    const r = parse(repos, sites);
    return r.ok ? [] : r.errors.map((e) => e.key);
  };

  it('accepts a Jira site and a repository with Jira, and fills the default statuses', () => {
    const r = parse(repo(', filter: component = Backend'));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.config.repositories[0]?.jira).toEqual({
      url: 'https://example.atlassian.net',
      emailEnv: 'JIRA_EMAIL',
      tokenEnv: 'JIRA_TOKEN',
      project: 'PROJ',
      filter: 'component = Backend',
      statuses: { trigger: 'AI-FACTORY', review: 'FOR REVIEW', merged: 'ACCEPTANCE' },
    });
  });

  it('gives a repository with no jira no jira value', () => {
    const r = parseConfigText(`${base}${oneRepo()}`, { FACTORY_DATABASE_URL: 'postgres://x' });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.config.repositories[0]).not.toHaveProperty('jira');
    expect(r.config.jira).toEqual({ sites: {} });
  });

  it('overrides one status and keeps the others', () => {
    const r = parse(repo(', statuses: { review: QA }'));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.config.repositories[0]?.jira?.statuses).toEqual({
      trigger: 'AI-FACTORY',
      review: 'QA',
      merged: 'ACCEPTANCE',
    });
    const none = parse(repo(', statuses: { merged: "" }'));
    if (!none.ok) throw new Error(JSON.stringify(none.errors));
    expect(none.config.repositories[0]?.jira?.statuses.merged).toBe('');
  });

  it('refuses an unknown key, a bad project, a http URL, and an empty trigger or review', () => {
    expect(keys(repo(', other: 1'))).toEqual(['repositories.0.jira']);
    expect(keys(repo('').replace('PROJ', 'proj'))).toEqual(['repositories.0.jira.project']);
    expect(keys(repo(''), site.replace('https', 'http'))).toEqual(['jira.sites.example.url']);
    expect(keys(repo(', statuses: { trigger: "" }'))).toEqual(['repositories.0.jira.statuses.trigger']);
    expect(keys(repo(', statuses: { review: "" }'))).toEqual(['repositories.0.jira.statuses.review']);
  });

  it('gives an error for an unknown site', () => {
    expect(keys(repo('').replace('site: example', 'site: other'))).toEqual(['repositories.0.jira.site']);
  });

  it('gives an error for the same site, project, and filter in two repositories', () => {
    const two = (f2: string, p2 = 'PROJ') =>
      `${repo(', filter: a = b')}  - repo: org/two\n    tokenEnv: TWO_TOKEN\n    authors: any\n    jira: { site: example, project: ${p2}${f2} }\n`;
    expect(keys(two(', filter: " a = b "'))).toEqual(['repositories.1']);
    expect(keys(two(', filter: c = d'))).toEqual([]);
    expect(keys(two(', filter: a = b', 'OTHER'))).toEqual([]);
    const bare = (p2: string) =>
      `${repo('')}  - repo: org/two\n    tokenEnv: TWO_TOKEN\n    authors: any\n    jira: { site: example, project: ${p2} }\n`;
    expect(keys(bare('PROJ'))).toEqual(['repositories.1']);
  });

  it('gives an error when trigger and review are the same status', () => {
    expect(keys(repo(', statuses: { review: ai-factory }'))).toEqual(['repositories.0.jira.statuses']);
  });

  it('refuses the removed key group, and needs no group with authors: trusted', () => {
    expect(keys(repo('', 'trusted'))).toEqual([]);
    expect(keys(repo(', group: g', 'trusted'))).toEqual(['repositories.0.jira']);
  });

  function oneRepo() {
    return 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
  }
});
