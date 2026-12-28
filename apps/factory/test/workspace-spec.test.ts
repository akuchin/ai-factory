import { describe, expect, it } from 'vitest';
import { workspaceSpec } from '../src/temporal/workspace-spec';

const environment = { image: 'env-img', volumes: [], files: [], env: {}, docker: false, tools: {} };
const config = {
  imageBuild: { maxMinutes: 30, maxAgeDays: 30 },
  toolcache: { image: 'base-img', volume: 'factory-toolcache' },
  environments: {
    plain: environment,
    java: { ...environment, tools: { java: 'zulu-21', 'aqua:anthropics/claude-code': '2.1.400' } },
    gradle: { ...environment, env: { GRADLE_USER_HOME: '/cache/gradle', TOKEN: { secret: 't' } } },
  },
};
const agent = { defaultImage: 'agent-img', tools: { 'aqua:anthropics/claude-code': '2.1.323' } };

describe('workspaceSpec', () => {
  it('gives no tools to an agent and an environment with no tools', () => {
    expect(workspaceSpec(config, {}, { defaultImage: 'agent-img' }, 1, 'r')).toEqual({
      taskId: 1,
      runId: 'r',
      image: 'agent-img',
      env: {},
      volumes: [],
      docker: false,
    });
  });

  it.each([{}, { environment: 'plain' }])('gives the agent CLI to a repository with no other tools: %o', (repo) => {
    expect(workspaceSpec(config, repo, agent, 1, 'r').tools?.tools).toEqual(agent.tools);
  });

  it('gives the plain values of env, not the secrets, and no vars key when it has none', () => {
    expect(workspaceSpec(config, { environment: 'gradle' }, agent, 1, 'r').vars).toEqual({
      GRADLE_USER_HOME: '/cache/gradle',
    });
    expect(workspaceSpec(config, { environment: 'plain' }, agent, 1, 'r')).not.toHaveProperty('vars');
  });

  it('adds the agent CLI to the tools of the environment, and the environment wins', () => {
    expect(workspaceSpec(config, { environment: 'java' }, agent, 1, 'r').tools).toEqual({
      image: 'base-img',
      volume: 'factory-toolcache',
      tools: { 'aqua:anthropics/claude-code': '2.1.400', java: 'zulu-21' },
      lock: '',
      lockPage: '',
    });
  });

  it('adds the tools and the plain variables of the repository to its environment', () => {
    const spec = workspaceSpec(
      config,
      {
        environment: 'gradle',
        environmentOverride: {
          tools: { node: '24' },
          env: { GRADLE_USER_HOME: '/cache/g2', UV_CACHE_DIR: '/cache/uv' },
        },
      },
      agent,
      1,
      'r',
    );
    expect(spec.vars).toEqual({ GRADLE_USER_HOME: '/cache/g2', UV_CACHE_DIR: '/cache/uv' });
    expect(spec.tools?.tools).toEqual({ 'aqua:anthropics/claude-code': '2.1.323', node: '24' });
  });

  it('names the image of a dockerfile by its text, not by the tools or the variables of the repository', () => {
    const built = (dockerfile: string) => ({
      ...config,
      environments: { rust: { ...environment, image: undefined, dockerfile } },
    });
    const repo = { environment: 'rust' };
    const override = { ...repo, environmentOverride: { tools: { node: '24' }, env: { A: 'b' } } };
    const first = workspaceSpec(built('FROM a'), repo, agent, 1, 'r');
    expect(first.image).toMatch(/^ai-factory-env-rust:[0-9a-f]{16}$/);
    expect(first.build).toEqual({ template: 'rust', dockerfile: 'FROM a', maxSeconds: 1800, maxAgeDays: 30 });
    expect(workspaceSpec(built('FROM a'), override, agent, 1, 'r').image).toBe(first.image);
    expect(workspaceSpec(built('FROM a '), repo, agent, 1, 'r').image).not.toBe(first.image);
  });

  it('changes the version of a tool of the environment', () => {
    const repo = { environment: 'java', environmentOverride: { tools: { java: 'zulu-17' }, env: {} } };
    expect(workspaceSpec(config, repo, agent, 1, 'r').tools?.tools).toMatchObject({ java: 'zulu-17' });
  });
});
