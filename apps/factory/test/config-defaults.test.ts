import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { DEFAULTS_PATH, loadConfig, pipelineLayers } from '../src/config';
import { buildPipeline, mergePipeline } from '../src/pipeline/load';
import { DEFAULT_CONFIG } from './helpers/default-config';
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
  it('takes setupMinutes of a runner, and refuses a value out of the range', () => {
    const runner = (value: string) =>
      `${minimal}runners:\n  - { name: r1, type: docker, labels: [], setupMinutes: ${value} }\n`;
    expect(load(runner('0.5')).runners[0]).toMatchObject({ setupMinutes: 0.5 });
    for (const bad of ['0', '61', '"x"']) expect(() => load(runner(bad)), bad).toThrow(/setupMinutes/);
  });

  it('takes commandSeconds of a runner, and refuses a value that is not a positive integer', () => {
    const runner = (value: string) =>
      `${minimal}runners:\n  - { name: r1, type: docker, labels: [], commandSeconds: ${value} }\n`;
    expect(load(runner('45')).runners[0]).toMatchObject({ commandSeconds: 45 });
    for (const bad of ['0', '1.5', '"x"']) expect(() => load(runner(bad)), bad).toThrow(/commandSeconds/);
  });

  it('needs only the values with no default', () => {
    const config = load(minimal);
    expect(config.runners).toEqual(DEFAULT_CONFIG.runners.map((r) => ({ ...DEFAULT_CONFIG.defaults.runner, ...r })));
    expect(config.repositories.map((r) => r.repo)).toEqual(['org/one']);
    expect(config.repositories[0]).toMatchObject({ runsOn: [], with: [] });
    expect(config.repositories[0]).not.toHaveProperty('epicLabel');
  });

  it('takes the API token settings, and rejects a bad value', () => {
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

  it('rejects a bad value in the translation settings', () => {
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
    expect(Object.keys(ex)).toEqual(
      expect.arrayContaining([
        'authProviders',
        'environments',
        'jira',
        'mcpServers',
        'repositories',
        'runners',
        'secrets',
      ]),
    );
    const config = load(stringify({ publicUrl: 'http://localhost:8080', ...ex }), {
      KC_CLIENT_SECRET: 'x',
      AUTH0_CLIENT_SECRET: 'x',
      FACTORY_SESSION_KEY: 'ab'.repeat(32),
    });
    expect(config.runners.find((r) => r.power)?.power).toMatchObject(DEFAULT_CONFIG.defaults.power);
    expect(Object.keys(config.mcpServers)).toEqual(['figma', 'atlassian', 'atlassian-local']);
    expect(config.repositories.find((r) => r.mcp)?.mcp).toEqual(['figma', 'atlassian']);
    expect(config.environments.java21).toMatchObject({ docker: true, files: [] });
  });
});

describe('the layers of factory.yaml', () => {
  it('gives the defaults of the items from "defaults" of factory.yaml', () => {
    const config = load(`${minimal}defaults:\n  repository: { label: ai }\n  runner: { slots: 1 }\n`);
    expect(config.repositories[0]).toMatchObject({ label: 'ai' });
    expect(config.runners[0]?.slots).toBe(1);
    expect(() => load(`${minimal}defaults:\n  other: {}\n`)).toThrow(/other/);
  });

  it('names the new key when factory.yaml still sets issueImages', () => {
    expect(() => load(`${minimal}issueImages: { maxCount: 1 }\n`)).toThrow(/renamed to .issueAttachments./);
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
    expect(config.claude['claude-code']?.models).toMatchObject({ base: 'opus', light: DEFAULTS.claude.models.light });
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
    expect(() =>
      load(
        `${minimal}pipeline: { steps: { code: { maxCostUsd: 5 } } }\npipelineLimits: { steps: { code: { maxCostUsd: 4 } } }\n`,
      ),
    ).toThrow(/org\/one is above pipelineLimits: steps.code.maxCostUsd is 5 \(limit 4\)/);
    expect(() => load(`${minimal}pipelineLimits: { maxFixRounds: -1 }\n`)).toThrow(/maxFixRounds/);
  });

  it('gives no tools to an environment with no tools', () => {
    const config = load(`${minimal}environments:\n  plain: { image: img }\n`);
    expect(config.environments.plain?.tools).toEqual({});
  });

  it('refuses a tool version that is a number, and a volume of the tool cache in an environment', () => {
    expect(() => load(`${minimal}environments:\n  j: { image: img, tools: { gradle: 8.10 } }\n`)).toThrow(
      /version as a string in quotes/,
    );
    const env = (volume: string) => `${minimal}environments:\n  j:\n    image: img\n    volumes: [${volume}]\n`;
    expect(() => load(env(`{ name: ${DEFAULT_CONFIG.toolcache.volume}, path: /cache }`))).toThrow(
      /must not mount the tool cache/,
    );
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

describe('runnerDisk', () => {
  it('refuses a stop limit above the clean limit', () => {
    const disk = (clean: number, stop: number) =>
      load(`${minimal}runnerDisk: { cleanBelowPercent: ${clean}, stopBelowPercent: ${stop} }\n`).runnerDisk;
    expect(disk(10, 10)).toMatchObject({ cleanBelowPercent: 10, stopBelowPercent: 10 });
    expect(() => disk(10, 11)).toThrow(/runnerDisk\.stopBelowPercent/);
  });
});

describe('configWatchSeconds', () => {
  it('takes 5 seconds, and refuses 2', () => {
    expect(load(`${minimal}configWatchSeconds: 5\n`).configWatchSeconds).toBe(5);
    expect(() => load(`${minimal}configWatchSeconds: 2\n`)).toThrow(/configWatchSeconds/);
  });
});
