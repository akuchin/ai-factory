import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentRegistry } from '../src/agent/registry';
import { SimulatedAgent } from '../src/agent/simulated';
import { agentErrors, agentNamesOf, type Config, loadConfig, parseConfigText, permittedAgents } from '../src/config';
import { ConfigHolder } from '../src/config-holder';
import { agentLayer, buildPipeline } from '../src/pipeline/load';
import type { PromptService } from '../src/prompts/service';
import { DEFAULTS } from './helpers/defaults';

const base = `
publicUrl: http://localhost:8080
gitAuthor: { name: Factory, email: factory@example.com }
agent: simulated
runners:
  - { name: d, type: docker }
`;
const repo = (extra = '') => `repositories:\n  - repo: org/one\n    tokenEnv: ONE_TOKEN\n${extra}`;
const team =
  'claude:\n  team-claude:\n    credentialEnv:\n      - { env: TEAM_CLAUDE_TOKEN, as: CLAUDE_CODE_OAUTH_TOKEN }\n';
const ENV = { FACTORY_DATABASE_URL: 'postgres://x' };

function load(yaml: string): Config {
  const dir = mkdtempSync(join(tmpdir(), 'factory-agents-'));
  const path = join(dir, 'factory.yaml');
  writeFileSync(path, yaml);
  return loadConfig({ FACTORY_CONFIG: path, ...ENV });
}

function errors(yaml: string): string {
  const r = parseConfigText(yaml, ENV);
  return r.ok ? '' : r.errors.map((e) => `${e.key}: ${e.message}`).join('\n');
}

describe('named agents in the configuration', () => {
  it('copies models, image, and tools of the built-in agent, but not the credential', () => {
    const c = load(`${base}${team}${repo()}`);
    const builtin = c.claude['claude-code'];
    expect(c.claude['team-claude']).toEqual({
      ...builtin,
      credentialEnv: [{ env: 'TEAM_CLAUDE_TOKEN', as: 'CLAUDE_CODE_OAUTH_TOKEN' }],
    });
    expect(builtin?.credentialEnv).toEqual(['CLAUDE_CODE_OAUTH_TOKEN']);
  });

  it('keeps the own models and image of a new agent', () => {
    const c = load(
      `${base}claude:\n  team-claude:\n    models: { base: own }\n    image: own:1\n    credentialEnv: [ANTHROPIC_API_KEY]\n${repo()}`,
    );
    expect(c.claude['team-claude']?.image).toBe('own:1');
    expect(c.claude['team-claude']?.models).toMatchObject({ base: 'own', light: DEFAULTS.claude.models.light });
  });

  it('requires credentialEnv for a new agent', () => {
    expect(errors(`${base}claude:\n  team-claude: { image: x }\n${repo()}`)).toMatch(/team-claude.credentialEnv/);
  });

  it('rejects a name in two sections and the name simulated', () => {
    const twice = `${base}claude:\n  shared: { credentialEnv: [ANTHROPIC_API_KEY] }\nopencode:\n  shared: { credentialEnv: [X_API_KEY] }\n${repo()}`;
    expect(errors(twice)).toMatch(/opencode.shared: the name "shared" is also in "claude"/);
    expect(errors(`${base}claude:\n  simulated: { credentialEnv: [ANTHROPIC_API_KEY] }\n${repo()}`)).toMatch(
      /claude.simulated: .*reserved/,
    );
  });

  it.each([
    ['claude', 'claude-code'],
    ['copilot', 'copilot-cli'],
    ['opencode', 'opencode'],
  ])('gives a hint for the old form of %s', (section, builtin) => {
    expect(errors(`${base}${section}: { image: x }\n${repo()}`)).toContain(
      `move the settings to \`${section}.${builtin}\``,
    );
  });

  it('checks the as values by the agent type', () => {
    const item = (section: string, as: string) =>
      errors(`${base}${section}:\n  new-one:\n    credentialEnv: [{ env: X, as: ${as} }]\n${repo()}`);
    expect(item('claude', 'OPENAI_API_KEY')).toMatch(/not accepted for claude-code/);
    expect(item('claude', 'ANTHROPIC_API_KEY')).toBe('');
    expect(item('copilot', 'FOO')).toMatch(/not accepted for copilot-cli/);
    expect(item('opencode', 'DEEPSEEK_API_KEY')).toBe('');
    expect(item('opencode', 'FOO')).toMatch(/_API_KEY/);
    expect(errors(`${base}claude:\n  new-one: { credentialEnv: [PLAIN_NAME] }\n${repo()}`)).toMatch(/PLAIN_NAME/);
  });

  it('accepts a configured agent in agent, repositories, and pipeline layers, and no other', () => {
    expect(errors(`${base}${team}${repo('    agent: team-claude\n')}`)).toBe('');
    expect(errors(`${base}${team}${repo('    agent: unknown\n')}`)).toMatch(
      /repositories.0.agent: .*Use one of: simulated, claude-code/,
    );
    expect(errors(`${base}${team}pipeline: { steps: { code: { agent: team-claude } } }\n${repo()}`)).toBe('');
    expect(errors(`${base}pipeline: { steps: { code: { agent: nope } } }\n${repo()}`)).toMatch(
      /pipeline.steps.code.agent/,
    );
    expect(errors(base.replace('agent: simulated', 'agent: nope') + repo())).toMatch(/^agent: /);
  });

  it('has the variable names in the reserved names and in secretEnvNames', () => {
    const c = load(`${base}${team}${repo()}`);
    expect(c.secretEnvNames).toContain('TEAM_CLAUDE_TOKEN');
    const env = `${base}${team}environments:\n  e:\n    image: i\n    env: { TEAM_CLAUDE_TOKEN: x }\n`;
    expect(errors(`${env}${repo('    environment: e\n')}`)).toMatch(/TEAM_CLAUDE_TOKEN/);
  });

  it('needs a docker runner for a named agent, and not for simulated', () => {
    const c = load(`${base}${team}${repo('    agent: team-claude\n')}`);
    const noDocker = { ...c, runners: [{ type: 'simulated' }] };
    expect(agentErrors(noDocker).map((e) => e.key)).toEqual(['repositories.0.agent']);
    expect(agentErrors({ ...noDocker, repositories: [{ agent: 'simulated' }] })).toEqual([]);
  });

  it('lists the names of the agents', () => {
    expect(agentNamesOf(load(`${base}${team}${repo()}`))).toEqual([
      'simulated',
      'claude-code',
      'team-claude',
      'copilot-cli',
      'opencode',
    ]);
  });
});

describe('the agent registry', () => {
  const prompts = {} as PromptService;

  it('adds, updates, and removes the agents at a reload', async () => {
    const holder = new ConfigHolder(load(`${base}${repo()}`));
    const registry = new AgentRegistry(holder, prompts, new SimulatedAgent(1));
    registry.sync();
    expect(Object.keys(registry.agents).sort()).toEqual(['claude-code', 'copilot-cli', 'opencode', 'simulated']);

    await holder.replace(load(`${base}${team}${repo()}`));
    registry.sync();
    const added = registry.agents['team-claude'];
    expect(added?.id).toBe('team-claude');
    expect((added as unknown as { type: string }).type).toBe('claude-code');

    await holder.replace(
      load(`${base}claude:\n  team-claude: { image: new:2, credentialEnv: [ANTHROPIC_API_KEY] }\n${repo()}`),
    );
    registry.sync();
    expect(registry.agents['team-claude']).toBe(added);
    expect((added as unknown as { defaultImage: string }).defaultImage).toBe('new:2');

    await holder.replace(load(`${base}${repo()}`));
    registry.sync();
    expect(registry.agents['team-claude']).toBeUndefined();
  });
});

describe('the agents of a project pipeline file', () => {
  const file = 'version: 1\nsteps:\n  code: { agent: team-claude }\n';
  const options = (permitted: string[]) => ({
    layers: [agentLayer('claude-code'), DEFAULTS.pipeline],
    agents: ['simulated', 'claude-code', 'team-claude'],
    permittedAgents: permitted,
    readFile: async () => null,
    source: 'test',
    grantedSecrets: [],
    limits: DEFAULTS.pipelineLimits,
  });

  it('refuses an agent that is not permitted and names the permitted ones', async () => {
    await expect(buildPipeline(file, options(['claude-code']))).rejects.toThrow(
      /step code.*"team-claude".*Use one of: claude-code/,
    );
  });

  it('accepts the agent of the repository', async () => {
    const p = await buildPipeline(file, options(['team-claude']));
    expect(p.code.agent).toBe('team-claude');
  });

  it('permits the agent of the repository and the step agents of factory.yaml', () => {
    const c = load(
      `${base}${team}pipeline: { steps: { review: { agent: claude-code } } }\n${repo('    agent: team-claude\n')}`,
    );
    const r = c.repositories[0];
    if (!r) throw new Error('no repository');
    expect(permittedAgents(c, r)).toEqual(['team-claude', 'claude-code']);
    expect(permittedAgents(load(`${base}${repo()}`), { agent: undefined, pipeline: undefined })).toEqual(['simulated']);
  });
});
