import type { Emit } from '@ai-factory/shared';
import { AbortError, abortableSleep, errorMessage } from '../util';
import { type DockerCli, stdoutText } from './docker-cli';

const DIND_IMAGE = 'docker:29.9.2-dind';
export const DIND_ALIAS = 'docker';
const DIND_READY_SECONDS = 60;

export async function startDind(
  cli: DockerCli,
  name: string,
  labels: string[],
  limits: string[],
  emit: Emit,
  signal?: AbortSignal,
): Promise<void> {
  emit('runner', {
    type: 'log',
    level: 'info',
    text: `Starting the Docker daemon of the run (${DIND_IMAGE}).`,
  });
  await cli.must(['network', 'create', ...labels, name], { signal });
  if (signal?.aborted) throw new AbortError();
  await cli.must(
    [
      'run',
      '--detach',
      '--privileged',
      '--name',
      `${name}-docker`,
      ...labels,
      ...limits,
      '--network',
      name,
      '--network-alias',
      DIND_ALIAS,
      '--env',
      'DOCKER_TLS_CERTDIR=',
      DIND_IMAGE,
    ],
    { signal, timeout: false },
  );
  if (signal?.aborted) throw new AbortError();
  for (let i = 0; i < DIND_READY_SECONDS; i++) {
    const r = await cli.call(['exec', `${name}-docker`, 'docker', 'version', '--format', '{{.Server.Version}}'], {
      signal,
    });
    if (signal?.aborted) throw new AbortError();
    if (r.exitCode === 0) {
      emit('runner', {
        type: 'log',
        level: 'info',
        text: `The Docker daemon of the run is ready (Docker ${stdoutText(r).trim()}).`,
      });
      return;
    }
    let detail = '';
    try {
      const s = await cli.call(['inspect', '-f', '{{.State.Running}}', `${name}-docker`], { signal });
      if (signal?.aborted) throw new AbortError();
      if (s.exitCode !== 0) detail = s.stderr.trim();
      else if (stdoutText(s).trim() === 'false') detail = 'The container is not running.';
      else detail = '';
      if (s.exitCode === 0 && detail === '') {
        await abortableSleep(1000, signal);
        continue;
      }
    } catch (err) {
      if (err instanceof AbortError) throw err;
      detail = errorMessage(err);
    }
    throw new Error(`The Docker daemon of the run stopped before it was ready. ${detail}`.trim());
  }
  throw new Error(`The Docker daemon of the run did not start in ${DIND_READY_SECONDS} s.`);
}
