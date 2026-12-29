import { MAX_IMAGE_BUILD_MINUTES } from '@ai-factory/shared';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Redactor } from '../src/events/log';
import { agentFor, loadConfig, parseConfigText, repoLanguages } from '../src/config';
import { DEFAULT_CONFIG } from './helpers/default-config';
import { DEFAULTS } from './helpers/defaults';

function load(yaml: string, extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-config-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x', ...extraEnv });
}

function errorKeys(yaml: string, extraEnv: Record<string, string> = {}): string[] {
  const r = parseConfigText(yaml, { FACTORY_DATABASE_URL: 'postgres://x', ...extraEnv });
  return r.ok ? [] : r.errors.map((e) => e.key);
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
  it('keeps the safe defaults: no GitHub write, trusted authors, no Docker daemon, no login provider, no admin', () => {
    const config = load(`${base}${oneRepo}`);
    expect(config.github.write).toBe(false);
    expect(config.repositories[0]?.authors).toBe('trusted');
    expect(config.environments['akamai-tools']?.docker).toBe(false);
    expect(config.authProviders).toEqual([]);
    expect(config.admins).toEqual([]);
  });

  it('fills the other fields of a block that has only some fields', () => {
    const config = load(
      `${base}claude: { claude-code: { image: 'custom:1' } }\ntemporal: { namespace: n }\n${oneRepo}`,
    );
    expect(config.claude['claude-code']).toEqual({ ...DEFAULTS.claude, image: 'custom:1' });
    expect(config.temporal).toEqual({ ...DEFAULT_CONFIG.temporal, namespace: 'n' });
  });

  it('rejects azure-blob run logs with no account or container', () => {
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

  const oldStore = 'runLogs: { store: azure-blob, azureBlob: { account: a, container: c } }\n';

  it('reads the old runLogs as the object store, and hides the Azure secrets', () => {
    const config = load(`${base}${oldStore}${oneRepo}`);
    expect(config.storage).toEqual({ type: 'azure-blob', azureBlob: { account: 'a', container: 'c' } });
    expect(config.secretEnvNames).toEqual(expect.arrayContaining(['AZURE_CLIENT_SECRET', 'FACTORY_AZURE_STORAGE_KEY']));
  });

  it.each(['storage: { type: file }', 'storage: {}'])('rejects the old runLogs together with "%s"', (storage) => {
    expect(() => load(`${base}${oldStore}${storage}\n${oneRepo}`)).toThrow(/storage.*runLogs/);
  });

  it('accepts runLogs.store file together with storage, and hides the AWS secrets for s3', () => {
    const text = 'runLogs: { store: file }\nstorage: { type: s3, s3: { bucket: b, region: r, prefix: p/ } }\n';
    const config = load(`${base}${text}${oneRepo}`);
    expect(config.storage.type).toBe('s3');
    expect(config.secretEnvNames).toContain('AWS_SECRET_ACCESS_KEY');
  });

  it.each([
    ['{ type: s3 }', 'storage.s3'],
    ['{ type: azure-blob }', 'storage.azureBlob'],
    ['{ type: s3, s3: { bucket: b, region: r, prefix: /p/ } }', 'storage.s3.prefix'],
    ['{ type: s3, s3: { bucket: b, region: r, prefix: p } }', 'storage.s3.prefix'],
    ['{ type: s3, s3: { bucket: b, region: r, endpoint: "http://u:pw@h" } }', 'storage.s3.endpoint'],
    ['{ type: s3, s3: { bucket: b, region: r, endpoint: "ftp://h" } }', 'storage.s3.endpoint'],
    [
      '{ type: azure-blob, azureBlob: { account: a, container: c, endpoint: "https://h?sig=1" } }',
      'storage.azureBlob.endpoint',
    ],
  ])('rejects the storage %s', (storage, key) => {
    expect(errorKeys(`${base}storage: ${storage}\n${oneRepo}`)).toEqual([key]);
  });

  it('accepts the name of a configured agent only', () => {
    const runner = 'runners:\n  - { name: d, type: docker }\n';
    expect(load(`${base.replace('agent: simulated', 'agent: claude-code')}${runner}${oneRepo}`).agent).toBe(
      'claude-code',
    );
    expect(errorKeys(`${base.replace('agent: simulated', 'agent: other')}${oneRepo}`)).toEqual(['agent']);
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

  it('rejects an unknown key and an unknown level in the models of Claude Code', () => {
    expect(errorKeys(`${base}claude:\n  claude-code:\n    model: opus\n${oneRepo}`)).toEqual(['claude.claude-code']);
    expect(errorKeys(`${base}claude:\n  claude-code:\n    models:\n      medium: opus\n${oneRepo}`)).toEqual([
      'claude.claude-code.models',
    ]);
  });

  it('accepts agent opencode and a strict opencode section', () => {
    const repos = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const runner = 'runners:\n  - { name: d, type: docker }\n';
    expect(load(`${base.replace('agent: simulated', 'agent: opencode')}${runner}${repos}`).agent).toBe('opencode');
    expect(
      load(`${base}opencode:\n  opencode:\n    models:\n      base: openai/gpt-6\n${repos}`).opencode.opencode?.models
        .base,
    ).toBe('openai/gpt-6');
    expect(errorKeys(`${base}opencode:\n  opencode:\n    model: x\n${repos}`)).toEqual(['opencode.opencode']);
  });

  it('changes one Copilot CLI model, and hides its token in the log', () => {
    const repos = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const config = load(
      `${base}copilot:\n  copilot-cli:\n    models:\n      base: gpt-6.1-sol\n    credentialEnv: [MY_COPILOT_TOKEN]\n${repos}`,
    );
    expect(config.copilot['copilot-cli']?.models).toEqual({ ...DEFAULTS.copilot.models, base: 'gpt-6.1-sol' });
    expect(config.secretEnvNames).toContain('MY_COPILOT_TOKEN');
    expect(errorKeys(`${base}copilot:\n  copilot-cli:\n    model: x\n${repos}`)).toEqual(['copilot.copilot-cli']);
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
    expect(errorKeys(`${base}repositories:\n  - repo: org/two\n    tokenEnv: TWO_TOKEN\n    agent: codex\n`)).toEqual([
      'repositories.0.agent',
    ]);
  });

  it('rejects a Git author with no valid email', () => {
    expect(
      errorKeys(`${base}
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    gitAuthor: { name: Work Name, email: not-an-email }
`),
    ).toEqual(['repositories.0.gitAuthor.email']);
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
    ['the folder .github', '{ repo: org/tools, path: .github }', '.path'],
    ['the folder .ai-factory', '{ repo: org/tools, path: .ai-factory }', '.path'],
    ['the folder .git', '{ repo: org/tools, path: .git }', '.path'],
    ['a path with a slash', '{ repo: org/tools, path: a/b }', '.path'],
    ['an unknown key', '{ repo: org/tools, write: true }', ''],
    ['an empty branch after "@"', '"org/a@"', ''],
    ['a branch with ".." after "@"', '"org/a@a..b"', ''],
    ['a branch with a space', '"org/a@a b"', ''],
    ['an empty branch', '{ repo: org/a, branch: "" }', '.branch'],
    ['a branch with ".."', '{ repo: org/a, branch: a..b }', '.branch'],
  ])('refuses %s in an item of "with"', (_name, item, key) => {
    const text = `${base}repositories:\n  - repo: org/main\n    tokenEnv: MAIN_TOKEN\n    with: [${item}]\n`;
    expect(new Set(errorKeys(text))).toEqual(new Set([`repositories.0.with.0${key}`]));
  });

  it.each([
    ['the main repository', '[org/main]', /own "with" list/],
    ['a repository two times', '[org/tools, org/tools]', /two times/],
    ['two repositories in one folder', '[org/tools, { repo: other/tools }]', /use the folder "tools"/],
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
    expect(
      errorKeys(`${base}
repositories:
  - repo: org/main
    tokenEnv: MAIN_TOKEN
    with:
      - { repo: org/a, description: "" }
`),
    ).toEqual(['repositories.0.with.0.description']);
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
    branchPrefix: factory/tools
`);
    expect(c.repositories.map((r) => r.branchPrefix)).toEqual(['factory/ng', 'factory/tools']);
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
    ).toThrow(/org\/tools is in "with" of org\/main and also a repository. Both give the branches ai-factory\/<issue>/);
  });

  it.each([0, 6])('refuses %i onboarding rounds', (rounds) => {
    const parsed = parseConfigText(
      `onboarding: { maxRounds: ${rounds} }\nrepositories:\n  - { repo: org/r0, tokenEnv: T0 }\n`,
    );
    expect(parsed.ok).toBe(false);
    expect(JSON.stringify(parsed.ok ? [] : parsed.errors)).toContain('onboarding.maxRounds');
  });

  it.each(['12', 'factory/12', 'Factory', 'factory/', '/factory', 'a//b', 'factory/epic-1', 'a..b'])(
    'rejects the branch prefix %s',
    (prefix) => {
      const text = `${base}repositories:\n  - repo: org/main\n    tokenEnv: MAIN_TOKEN\n    branchPrefix: "${prefix}"\n`;
      expect(errorKeys(text)).toEqual(['repositories.0.branchPrefix']);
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

  describe('the image of an environment', () => {
    const file = (name: string, body: string) => `${base}  ${name}: ${body}\n${oneRepo}`;

    it.each([
      ['both image and dockerfile', 'rust', '{ image: a, dockerfile: FROM a }', /"rust" must have exactly one of/],
      ['no image and no dockerfile', 'rust', '{}', /"rust" must have exactly one of/],
      ['an empty dockerfile', 'rust', '{ dockerfile: "  " }', /empty "dockerfile"/],
      ['a name that ends with "-"', 'rust-', '{ dockerfile: FROM a }', /must not start or end with "-"/],
    ])('refuses %s', (_name, template, body, error) => {
      expect(() => load(file(template, body))).toThrow(error);
      expect(errorKeys(file(template, body))).toContain(`environments.${template}`);
    });

    it('accepts a template with only a dockerfile', () => {
      expect(load(file('rust', '{ dockerfile: FROM a }')).environments.rust?.dockerfile).toBe('FROM a');
    });

    it('refuses a dockerfile in the environment map of a repository', () => {
      expect(() =>
        load(`${base}  rust: { dockerfile: FROM a }
repositories:
  - repo: org/two
    tokenEnv: TWO_TOKEN
    environment: { name: rust, dockerfile: FROM b }
`),
      ).toThrow(/dockerfile/);
    });

    it('refuses a build limit above the largest one', () => {
      expect(() => load(`${base}${oneRepo}imageBuild: { maxMinutes: ${MAX_IMAGE_BUILD_MINUTES + 1} }\n`)).toThrow(
        /imageBuild\.maxMinutes/,
      );
    });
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

    it('fills the power block of a runner from defaults.power of the defaults file', () => {
      expect(load(runner(power(''))).runners[0]?.power).toEqual({
        ...DEFAULT_CONFIG.defaults.power,
        provider: 'azure-vm',
        resourceGroup: 'rg',
        vm: 'vm1',
      });
      expect(DEFAULT_CONFIG.defaults.power).toEqual({
        idleMinutes: expect.any(Number),
        pollSeconds: expect.any(Number),
        startMinutes: expect.any(Number),
        stopMinutes: expect.any(Number),
      });
    });

    it('lets a runner override stopMinutes', () => {
      expect(load(runner(power('      stopMinutes: 3\n'))).runners[0]?.power).toMatchObject({ stopMinutes: 3 });
      expect(errorKeys(runner(power('      stopMinutes: 0\n')))).toEqual(['runners.0.power.stopMinutes']);
    });

    it('refuses another provider, an unknown key, and idleMinutes 0', () => {
      expect(() => load(runner('    power:\n      provider: gcp-vm\n'))).toThrow(/provider/);
      expect(errorKeys(runner(power('      extra: 1\n')))).toEqual(['runners.0.power']);
      expect(errorKeys(runner(power('      idleMinutes: 0\n')))).toEqual(['runners.0.power.idleMinutes']);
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

    describe('aws-ec2', () => {
      const aws = (region: string, instanceId: string) =>
        runner(`    power:\n      provider: aws-ec2\n      region: ${region}\n      instanceId: ${instanceId}\n`);

      it('fills the times from defaults.power', () => {
        expect(load(aws('us-gov-west-1', 'i-0abc')).runners[0]?.power).toEqual({
          ...DEFAULT_CONFIG.defaults.power,
          provider: 'aws-ec2',
          region: 'us-gov-west-1',
          instanceId: 'i-0abc',
        });
      });

      it('refuses an availability zone as the region and a name as the instance ID', () => {
        expect(errorKeys(aws('eu-central-1a', 'build-1'))).toEqual([
          'runners.0.power.region',
          'runners.0.power.instanceId',
        ]);
      });

      it('hides the AWS login only when a runner uses aws-ec2', () => {
        const login = {
          AWS_ACCESS_KEY_ID: 'key-id-1',
          AWS_SECRET_ACCESS_KEY: 'secret-1',
          AWS_SESSION_TOKEN: 'session-1',
        };
        const text = Object.values(login).join(' ');
        const redact = (yaml: string) => new Redactor(load(yaml).secretEnvNames, login).redact(text);
        expect(redact(aws('eu-central-1', 'i-0abc'))).toBe('*** *** ***');
        expect(redact(runner(''))).toBe(text);
      });
    });
  });

  describe('access', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const provider = (id: string, extra = '') =>
      `  - { id: ${id}, name: N, issuer: 'https://kc.example.com/realms/f', clientId: c, clientSecretEnv: ${id.toUpperCase()}_SECRET, rolesClaims: [roles]${extra} }\n`;
    const secrets = { KC_SECRET: 's1', AUTH0_SECRET: 's2', FACTORY_SESSION_KEY: 'ab'.repeat(32) };

    it('gives empty access to a repository with no access block', () => {
      const config = load(`${base}${oneRepo}`);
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

    it.each([
      ['an empty list of role claims', provider('kc').replace('[roles]', '[]'), 'authProviders.0.rolesClaims'],
      ['an unknown key of a provider', provider('kc', ', extra: 1'), 'authProviders.0'],
      ['the provider id none', provider('none').replace('NONE_SECRET', 'KC_SECRET'), 'authProviders.0.id'],
    ])('refuses %s', (_name, providers, key) => {
      expect(errorKeys(`${base}authProviders:\n${providers}${oneRepo}`, secrets)).toEqual([key]);
    });

    it('refuses an unknown key in the access of a repository', () => {
      const text = `${base}authProviders:\n${provider('kc')}${oneRepo}`;
      expect(errorKeys(`${text}    access: { viewers: reader }\n`, secrets)).toEqual([]);
      expect(errorKeys(`${text}    access: { viewer: reader }\n`, secrets)).toEqual(['repositories.0.access']);
    });
  });
});

describe('parseConfigText', () => {
  const env = { FACTORY_DATABASE_URL: 'postgres://x' };
  const repo = (n: number, extra = '') => `  - { repo: org/r${n}, tokenEnv: T${n}${extra} }\n`;
  const keys = errorKeys;

  it('gives one error with an empty key for a YAML error or a text that is not a map', () => {
    for (const text of ['a: [', '- x\n', 'just text']) {
      const r = parseConfigText(text, env);
      expect(r).toMatchObject({ ok: false });
      expect(!r.ok && r.errors.map((e) => e.key)).toEqual(['']);
    }
  });

  describe('docsUrl', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    it('takes null and a custom address', () => {
      expect(load(`${base}${oneRepo}docsUrl: null\n`).docsUrl).toBeNull();
      expect(load(`${base}${oneRepo}docsUrl: https://docs.example.com/\n`).docsUrl).toBe('https://docs.example.com/');
    });
    it('refuses a wrong address', () => {
      expect(errorKeys(`${base}${oneRepo}docsUrl: not a url\n`)).toContain('docsUrl');
      expect(errorKeys(`${base}${oneRepo}docsUrl: "javascript:alert(1)"\n`)).toEqual(['docsUrl']);
    });
  });

  describe('notifications.email', () => {
    const oneRepo = 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
    const block = (smtp: string) =>
      `${base}${oneRepo}notifications:\n  email:\n    from: factory@example.com\n    smtp:\n${smtp}`;
    it('T6: starts with no block, and the block is off', () => {
      expect(load(`${base}${oneRepo}`).notifications?.email).toBeUndefined();
    });

    it('R1: gives the port and secure defaults only when the block is set, and keeps the own values', () => {
      const config = load(block('      host: smtp.example.com\n'));
      expect(config.notifications?.email?.smtp).toEqual({ ...DEFAULT_CONFIG.defaults.smtp, host: 'smtp.example.com' });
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
    const text = `${base}pipeline: { steps: { code: { maxCostUsd: 5 } } }\npipelineLimits: { steps: { code: { maxCostUsd: 4 } } }\nrepositories:\n${repo(0)}`;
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
      statuses: DEFAULT_CONFIG.defaults.repository.jira.statuses,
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
      ...DEFAULT_CONFIG.defaults.repository.jira.statuses,
      review: 'QA',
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
    expect(keys(repo(', statuses: { trigger: AI-FACTORY, review: ai-factory }'))).toEqual([
      'repositories.0.jira.statuses',
    ]);
  });

  it('refuses the removed key group, and needs no group with authors: trusted', () => {
    expect(keys(repo('', 'trusted'))).toEqual([]);
    expect(keys(repo(', group: g', 'trusted'))).toEqual(['repositories.0.jira']);
  });

  function oneRepo() {
    return 'repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n';
  }
});
