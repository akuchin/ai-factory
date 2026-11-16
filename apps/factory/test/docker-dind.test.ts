/**
 * An integration test of the Docker daemon of a run ("docker: true" of an environment template).
 * It uses the real Docker runner. It is skipped if Docker or the image factory/agent-base:1 is not available.
 * The first run pulls the docker:dind image and the busybox image in the sidecar.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import type { EventBody } from '@ai-factory/shared';
import { DockerRunner } from '../src/runner/docker';
import type { Workspace } from '../src/runner/types';

function dockerReady(): boolean {
  try {
    execFileSync('docker', ['image', 'inspect', 'factory/agent-base:1'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function docker(...args: string[]): string {
  return execFileSync('docker', args, { encoding: 'utf8' }).trim();
}

describe.skipIf(!dockerReady())('Docker daemon of a run', () => {
  const runner = new DockerRunner('test', 'local', 1);
  const events: EventBody[] = [];
  const emit = (_s: unknown, b: EventBody) => void events.push(b);
  const runId = randomUUID();
  let ws: Workspace | null = null;

  afterAll(async () => {
    if (ws) await runner.remove(ws);
  });

  async function sh(script: string): Promise<{ exitCode: number; out: string[] }> {
    const out: string[] = [];
    const r = await runner.exec(ws!, ['sh', '-c', script], {
      signal: new AbortController().signal,
      onStdout: (l) => out.push(l),
      onStderr: (l) => out.push(l),
    });
    return { exitCode: r.exitCode, out };
  }

  it('gives the workspace its own Docker daemon and no host socket', async () => {
    ws = await runner.start(
      { taskId: 999_001, runId, image: 'factory/agent-base:1', env: {}, docker: true },
      emit as never,
    );

    const env = await sh(
      'echo "$DOCKER_HOST $TESTCONTAINERS_HOST_OVERRIDE"; test -e /var/run/docker.sock && echo "host socket"',
    );
    expect(env.out).toEqual(['tcp://docker:2375 docker']);

    // The daemon answers, and a container of the daemon is reachable on the host name "docker".
    const ping = await sh('curl -fsS http://docker:2375/_ping');
    expect(ping.out).toEqual(['OK']);
    const run = await sh(
      [
        'curl -fsS -X POST "http://docker:2375/images/create?fromImage=busybox&tag=1.37" >/dev/null',
        `id=$(curl -fsS -H 'Content-Type: application/json' -d '{"Image":"busybox:1.37","Cmd":["sh","-c","echo hi | nc -l -p 7000"],"HostConfig":{"PortBindings":{"7000/tcp":[{"HostPort":"7000"}]}},"ExposedPorts":{"7000/tcp":{}}}' http://docker:2375/containers/create | sed 's/.*"Id":"\\([^"]*\\)".*/\\1/')`,
        'curl -fsS -X POST "http://docker:2375/containers/$id/start"',
        'for i in $(seq 1 20); do r=$(curl -s --max-time 1 telnet://docker:7000 </dev/null) && [ -n "$r" ] && echo "$r" && break; sleep 0.5; done',
      ].join('\n'),
    );
    expect(run.out).toContain('hi');

    // The daemon of the run is not the host daemon: the host does not see the busybox container.
    expect(docker('ps', '--filter', 'ancestor=busybox:1.37', '--quiet')).toBe('');
  }, 180_000);

  it('removes the workspace, the sidecar, and the network of the run', async () => {
    await runner.remove(ws!);
    ws = null;
    expect(docker('ps', '--all', '--quiet', '--filter', `label=ai-factory.run=${runId}`)).toBe('');
    expect(docker('network', 'ls', '--quiet', '--filter', `label=ai-factory.run=${runId}`)).toBe('');
    expect((await runner.listOrphans(new Set())).filter((o) => o.runId === runId)).toEqual([]);
  }, 60_000);
});
