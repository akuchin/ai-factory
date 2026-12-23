import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { DEFAULTS_PATH, loadConfig, pipelineLayers } from '../src/config';
import { buildPipeline, mergePipeline } from '../src/pipeline/load';
import { DEFAULTS } from './helpers/defaults';

function load(yaml: string, extraEnv: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-defaults-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, FACTORY_DATABASE_URL: 'postgres://x', ...extraEnv });
}

const minimal = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
repositories:
  - { repo: org/one, tokenEnv: ONE_TOKEN }
`;

function commentedExamples(): Record<string, unknown> {
  const lines = readFileSync(DEFAULTS_PATH, 'utf8').split('\n');
  const out: Record<string, unknown> = {};
  for (let i = 0; i < lines.length; i++) {
    const head = /^(\s*)# ([A-Za-z]+):\s*$/.exec(lines[i] ?? '');
    if (!head) continue;
    const indent = head[1] ?? '';
    const block = [`${head[2]}:`];
    for (let j = i + 1; j < lines.length && (lines[j] ?? '').startsWith(`${indent}#   `); j++) {
      block.push((lines[j] ?? '').slice(indent.length + 2));
    }
    const example = parse(block.join('\n'));
    if (indent) out.github = { ...(out.github as object), ...example };
    else Object.assign(out, example);
  }
  return out;
}

describe('factory.defaults.yaml', () => {
  it('R21: gives runners a commandSeconds of 300, and refuses a value that is not a positive integer', () => {
    const runner = (value: string) =>
      `${minimal}runners:\n  - { name: r1, type: docker, labels: [], commandSeconds: ${value} }\n`;
    expect(load(minimal).runners[0]).toMatchObject({ commandSeconds: 300 });
    expect(load(runner('45')).runners[0]).toMatchObject({ commandSeconds: 45 });
    for (const bad of ['0', '1.5', '"x"']) expect(() => load(runner(bad)), bad).toThrow(/commandSeconds/);
  });

  it('needs only the values with no default', () => {
    const config = load(minimal);
    expect(config.runners).toEqual([
      { name: 'sim-1', type: 'simulated', host: 'local', slots: 3, labels: [], pull: 'missing', commandSeconds: 300 },
    ]);
    expect(config.repositories[0]).toMatchObject({ label: 'factory', authors: 'trusted', runsOn: [], with: [] });
    expect(config.repositories[0]).not.toHaveProperty('epicLabel');
    expect(config.repositories[0]?.access).toEqual({ viewers: [], approvers: [] });
    expect(config.pipeline.steps?.code).toEqual({ model: 'base', maxMinutes: 60, maxCostUsd: 5 });
  });

  it('has the API token settings, and the schema rejects a bad value', () => {
    expect(load(minimal).apiTokens).toEqual({ dayChoices: [7, 30, 90, 365], neverExpires: true, maxPerUser: 10 });
    expect(() => load(`${minimal}apiTokens:\n  neverExpires: "yes"\n`)).toThrow(/neverExpires/);
    const set = (v: string) => `${minimal}apiTokens:\n  dayChoices: ${v}\n`;
    expect(load(set('[1, 3650]')).apiTokens.dayChoices).toEqual([1, 3650]);
    for (const bad of ['[]', '[0]', '[3651]', '[1.5]']) expect(() => load(set(bad)), bad).toThrow(/dayChoices/);
    expect(() => load(`${minimal}apiTokens:\n  maxPerUser: 0\n`)).toThrow(/maxPerUser/);
  });

  it('takes authors: any and rejects an unknown value of authors', () => {
    const withAuthors = (v: string) => minimal.replace('tokenEnv: ONE_TOKEN', `tokenEnv: ONE_TOKEN, authors: ${v}`);
    expect(load(withAuthors('any')).repositories[0]?.authors).toBe('any');
    expect(() => load(withAuthors('everyone'))).toThrow(/authors/);
  });

  it('has the translation settings, and the schema rejects a bad value', () => {
    const config = load(minimal);
    expect(config.translation.level).toBe('light');
    expect(config.translation.glossary).toContain('pull request');
    expect(config.translation.maxCostUsd).toBeGreaterThan(0);
    expect(config.translation.maxSeconds).toBeGreaterThan(0);
    expect(() => load(`${minimal}translation: { maxCostUsd: 0 }\n`)).toThrow(/maxCostUsd/);
    expect(() => load(`${minimal}translation: { maxSeconds: -1 }\n`)).toThrow(/maxSeconds/);
    expect(() => load(`${minimal}translation: { maxSeconds: null }\n`)).toThrow(/maxSeconds/);
    expect(() => load(`${minimal}translation: { level: huge }\n`)).toThrow(/level/);
    expect(() => load(`${minimal}translation: { glossary: [''] }\n`)).toThrow(/glossary/);
    expect(() => load(`${minimal}translation: { glossary: null }\n`)).toThrow(/glossary/);
  });

  it('tells which values factory.yaml must set', () => {
    expect(() => load('repositories: [{ repo: org/one, tokenEnv: T }]\n')).toThrow(
      /set this value in factory.yaml[\s\S]*publicUrl|publicUrl[\s\S]*set this value in factory.yaml/,
    );
    expect(() => load(minimal.replace(/repositories:[\s\S]*/, 'repositories: []\n'))).toThrow(
      /add at least one repository/,
    );
  });

  it('has commented examples that are a correct configuration', () => {
    const ex = commentedExamples();
    expect(Object.keys(ex).sort()).toEqual(
      [
        'authProviders',
        'environments',
        'github',
        'gitAuthor',
        'jira',
        'mcpServers',
        'notifications',
        'pipelineLimits',
        'repositories',
        'runners',
        'secrets',
      ].sort(),
    );
    const config = load(stringify({ publicUrl: 'http://localhost:8080', ...ex }), {
      KC_CLIENT_SECRET: 'x',
      AUTH0_CLIENT_SECRET: 'x',
      FACTORY_SESSION_KEY: 'ab'.repeat(32),
    });
    expect(config.runners.find((r) => r.power)?.power).toMatchObject({ idleMinutes: 15 });
    expect(Object.keys(config.mcpServers)).toEqual(['figma', 'atlassian', 'atlassian-local']);
    expect(config.repositories.find((r) => r.mcp)?.mcp).toEqual(['figma', 'atlassian']);
    expect(config.environments['java25-gradle']).toMatchObject({ docker: true, volumes: [], files: [] });
  });
});

describe('the layers of factory.yaml', () => {
  it('gives the defaults of the items from "defaults" of factory.yaml', () => {
    const config = load(`${minimal}defaults:\n  repository: { label: ai }\n  runner: { slots: 1 }\n`);
    expect(config.repositories[0]).toMatchObject({ label: 'ai' });
    expect(config.runners[0]?.slots).toBe(1);
    expect(() => load(`${minimal}defaults:\n  other: {}\n`)).toThrow(/other/);
  });

  it('stops with a clear message when factory.yaml still sets epicLabel', () => {
    const removed = /epicLabel. was removed/;
    expect(() => load(`${minimal.replace('ONE_TOKEN }', 'ONE_TOKEN, epicLabel: factory-epic }')}`)).toThrow(removed);
    expect(() => load(`${minimal}defaults:\n  repository: { epicLabel: x }\n`)).toThrow(removed);
  });

  it('replaces a list and merges an object', () => {
    const config = load(
      `${minimal}claude:\n  claude-code:\n    models: { base: opus }\n    credentialEnv: [ANTHROPIC_API_KEY]\n`,
    );
    expect(config.claude['claude-code']?.models).toMatchObject({ base: 'opus', light: 'haiku' });
    expect(config.claude['claude-code']?.credentialEnv).toEqual(['ANTHROPIC_API_KEY']);
  });

  it('builds the pipeline from the factory, the repository, and the project', async () => {
    const config =
      load(`${minimal.replace('tokenEnv: ONE_TOKEN }', 'tokenEnv: ONE_TOKEN, pipeline: { maxFixRounds: 1 } }')}
pipeline:
  specApproval: auto
  maxFixRounds: 5
  steps: { review: { maxCostUsd: 1 } }
`);
    const repo = config.repositories[0];
    if (!repo) throw new Error('no repository');
    const p = await buildPipeline('version: 1\nsteps:\n  review:\n    maxMinutes: 5\n', {
      layers: pipelineLayers(config, repo),
      limits: repo.pipelineLimits,
      agents: ['simulated'],
      permittedAgents: ['simulated'],
      readFile: async () => null,
      source: 'test',
      grantedSecrets: [],
    });
    expect(p.specApproval).toBe('auto');
    expect(p.maxFixRounds).toBe(1);
    expect(p.checks[0]).toMatchObject({ role: 'review', maxCostUsd: 1, maxSeconds: 300, agent: 'simulated' });
    expect(() => load(`${minimal}pipeline: { maxFixRounds: 99 }\n`)).toThrow(/maxFixRounds/);
  });

  it('gives a repository the limits of the factory with its own limits over them', () => {
    const config =
      load(`${minimal.replace('tokenEnv: ONE_TOKEN }', 'tokenEnv: ONE_TOKEN, pipelineLimits: { maxPrRounds: 5 } }')}
pipelineLimits: { maxFixRounds: 4, maxPrRounds: 2 }
`);
    expect(config.pipelineLimits).toMatchObject({
      maxFixRounds: 4,
      maxPrRounds: 2,
      maxSpecChanges: null,
      maxConflictRounds: null,
    });
    expect(config.repositories[0]?.pipelineLimits).toMatchObject({ maxFixRounds: 4, maxPrRounds: 5 });
  });

  it('refuses a pipeline of factory.yaml above the limits at the start', () => {
    expect(() => load(`${minimal}pipelineLimits: { steps: { code: { maxCostUsd: 4 } } }\n`)).toThrow(
      /org\/one is above pipelineLimits: steps.code.maxCostUsd is 5 \(limit 4\)/,
    );
    expect(() => load(`${minimal}pipelineLimits: { maxFixRounds: -1 }\n`)).toThrow(/maxFixRounds/);
  });

  it('has the defaults of the opencode section', () => {
    expect(load(minimal).opencode.opencode).toEqual({
      models: {
        'x-strong': 'anthropic/claude-fable-5-2',
        strong: 'anthropic/claude-opus-5-5',
        base: 'anthropic/claude-sonnet-5-5',
        light: 'anthropic/claude-haiku-5-5',
      },
      credentialEnv: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENROUTER_API_KEY'],
      image: 'ghcr.io/akuchin/ai-factory/agent-base:1',
      tools: DEFAULTS.opencode.tools,
    });
  });

  it('gives no tools to an environment, and the tool cache of the base image', () => {
    const config = load(`${minimal}environments:\n  plain: { image: img }\n`);
    expect(config.environments.plain?.tools).toEqual({});
    expect(config.toolcache).toEqual({
      image: 'ghcr.io/akuchin/ai-factory/ai-factory-base:1',
      volume: 'factory-toolcache',
    });
  });

  it('refuses a tool version that is a number, and a volume of the tool cache in an environment', () => {
    expect(() => load(`${minimal}environments:\n  j: { image: img, tools: { gradle: 8.10 } }\n`)).toThrow(
      /version as a string in quotes/,
    );
    const env = (volume: string) =>
      `${minimal}environments:\n  j:\n    image: img\n    tools: { java: "21" }\n    volumes: [${volume}]\n`;
    expect(() => load(env('{ name: factory-toolcache, path: /cache }'))).toThrow(/must not mount the tool cache/);
    expect(() => load(env('{ name: c, path: /opt/mise/x }'))).toThrow(/must not use the path \/opt\/mise\/x/);
  });

  it('reads plain values and secrets in env, and refuses a variable of the runner', () => {
    const vars = (v: string) =>
      `${minimal}secrets: { s: { env: S_VALUE } }\nenvironments:\n  j: { image: img, env: { ${v} } }\n`;
    expect(
      load(vars('GRADLE_USER_HOME: /cache/gradle, npm_config_store_dir: /cache/pnpm, T: { secret: s }')).environments.j
        ?.env,
    ).toEqual({
      GRADLE_USER_HOME: '/cache/gradle',
      npm_config_store_dir: '/cache/pnpm',
      T: { secret: 's' },
    });
    expect(() => load(vars('"A-B": x'))).toThrow(/env.A-B: Invalid key in record/);
    expect(() => load(vars('T: { secret: missing }'))).toThrow(/uses the secret "missing"/);
    for (const name of ['PATH', 'DOCKER_HOST', 'MISE_DATA_DIR', 'FACTORY_X', 'CLAUDE_CODE_OAUTH_TOKEN'])
      expect(() => load(vars(`${name}: x`))).toThrow(new RegExp(`must not set the variable ${name}`));
  });

  it('refuses a plain value that is the name of a secret, the old form of a secret', () => {
    const old = `${minimal}secrets: { s: { env: S_VALUE } }\nenvironments:\n  j: { image: img, env: { T: s } }\n`;
    expect(() => load(old)).toThrow(/the variable T of the environment "j" is "s", the name of a secret/);
  });

  it('gives the agent of the repository over a step agent in "pipeline" of the factory', () => {
    const config = load(`${minimal}pipeline: { steps: { code: { agent: copilot-cli } } }\n`);
    const codeAgent = (agent?: 'claude-code') =>
      mergePipeline(pipelineLayers(config, { agent, pipeline: undefined })).steps.code.agent;
    expect(codeAgent()).toBe('copilot-cli');
    expect(codeAgent('claude-code')).toBe('claude-code');
  });
});

describe('configWatchSeconds', () => {
  it('is 30 by default, and the schema refuses 2', () => {
    expect(load(minimal).configWatchSeconds).toBe(30);
    expect(load(`${minimal}configWatchSeconds: 5\n`).configWatchSeconds).toBe(5);
    expect(() => load(`${minimal}configWatchSeconds: 2\n`)).toThrow(/configWatchSeconds/);
  });
});
