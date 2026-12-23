import { describe, expect, it } from 'vitest';
import { dockerEndpointProblems } from '../src/startup/docker-endpoint';

type Input = Parameters<typeof dockerEndpointProblems>[0];

const runner = (name: string, type: string, host: string) => ({ name, type, host });

function config(o: {
  agent?: string;
  runners?: ReturnType<typeof runner>[];
  languages?: string[];
  repoLanguages?: string[];
}): Input {
  return {
    agent: o.agent ?? 'simulated',
    runners: o.runners ?? [runner('sim-1', 'simulated', 'local')],
    translation: { languages: o.languages ?? [] },
    repositories: o.repoLanguages ? [{ translation: { languages: o.repoLanguages } }] : [],
    claude: { 'claude-code': {}, 'team-claude': {} },
    copilot: { 'copilot-cli': {} },
    opencode: { opencode: {} },
  } as unknown as Input;
}

const none = () => false;
const socket = (path: string) => (p: string) => p === path;
const local = [runner('box', 'docker', 'local')];

describe('dockerEndpointProblems', () => {
  it('names a local runner when there is no socket', () => {
    const problems = dockerEndpointProblems(config({ runners: local }), {}, none);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('box');
    expect(problems[0]).toContain('ssh://');
  });

  it('accepts a local runner with the socket', () => {
    expect(dockerEndpointProblems(config({ runners: local }), {}, socket('/var/run/docker.sock'))).toEqual([]);
  });

  it('refuses a local runner when DOCKER_HOST is remote', () => {
    const env = { DOCKER_HOST: 'ssh://x' };
    expect(dockerEndpointProblems(config({ runners: local }), env, () => true)).toHaveLength(1);
  });

  it('uses the path of a unix DOCKER_HOST', () => {
    const env = { DOCKER_HOST: 'unix:///tmp/d.sock' };
    expect(dockerEndpointProblems(config({ runners: local }), env, socket('/tmp/d.sock'))).toEqual([]);
    expect(dockerEndpointProblems(config({ runners: local }), env, socket('/var/run/docker.sock'))).toHaveLength(1);
  });

  it('accepts an ssh runner with no socket and ignores a simulated runner', () => {
    const ssh = [runner('far', 'docker', 'ssh://u@h')];
    expect(dockerEndpointProblems(config({ runners: ssh }), {}, none)).toEqual([]);
    expect(dockerEndpointProblems(config({}), {}, none)).toEqual([]);
  });

  it('needs a Docker endpoint for the CLI translator', () => {
    const problems = dockerEndpointProblems(config({ agent: 'claude-code', languages: ['ru'] }), {}, none);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('DOCKER_HOST');
    expect(problems[0]).toContain('translation.languages');
  });

  it('needs a Docker endpoint for the OpenCode translator', () => {
    const problems = dockerEndpointProblems(config({ agent: 'opencode', languages: ['ru'] }), {}, none);
    expect(problems).toHaveLength(1);
  });

  it('accepts the CLI translator with a remote DOCKER_HOST', () => {
    const c = config({ agent: 'claude-code', languages: ['ru'] });
    expect(dockerEndpointProblems(c, { DOCKER_HOST: 'ssh://x' }, none)).toEqual([]);
  });

  it('sees the languages of a repository', () => {
    const c = config({ agent: 'claude-code', languages: [], repoLanguages: ['it'] });
    expect(dockerEndpointProblems(c, {}, none)).toHaveLength(1);
  });

  it('has no translator problem with the simulated agent', () => {
    expect(dockerEndpointProblems(config({ languages: ['ru'] }), {}, none)).toEqual([]);
  });
});
