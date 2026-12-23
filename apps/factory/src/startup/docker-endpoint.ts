import { type Config, configuredAgent } from '../config';

type Input = Pick<Config, 'agent' | 'runners' | 'translation' | 'repositories' | 'claude' | 'copilot' | 'opencode'>;

const DEFAULT_SOCKET = '/var/run/docker.sock';

function remoteHost(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.DOCKER_HOST) && !env.DOCKER_HOST?.startsWith('unix://');
}

function socketPath(env: NodeJS.ProcessEnv): string {
  return env.DOCKER_HOST?.startsWith('unix://') ? env.DOCKER_HOST.slice('unix://'.length) : DEFAULT_SOCKET;
}

export function dockerEndpointProblems(
  config: Input,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean,
): string[] {
  const problems: string[] = [];
  const socket = socketPath(env);
  const hasSocket = exists(socket);
  for (const r of config.runners) {
    if (r.type !== 'docker' || r.host !== 'local') continue;
    if (remoteHost(env)) {
      problems.push(
        `Runner ${r.name} has host: local, but DOCKER_HOST is ${env.DOCKER_HOST}. Use host: ssh://user@host, or unset DOCKER_HOST.`,
      );
    } else if (!hasSocket) {
      problems.push(
        `Runner ${r.name} has host: local, but the Docker socket ${socket} does not exist. Use host: ssh://user@host.`,
      );
    }
  }
  const translates =
    config.translation.languages.length > 0 ||
    config.repositories.some((r) => (r.translation?.languages.length ?? 0) > 0);
  const containerAgent = [config.agent, ...config.repositories.map((r) => r.agent ?? config.agent)].some(
    (a) => configuredAgent(config, a) !== undefined,
  );
  if (containerAgent && translates && !remoteHost(env) && !hasSocket) {
    problems.push(
      `The translation runs in a Docker container, but there is no Docker endpoint (no socket ${socket}). ` +
        'Set DOCKER_HOST (the chart value factory.dockerHost) to an ssh:// host, or set translation.languages: [].',
    );
  }
  return problems;
}
