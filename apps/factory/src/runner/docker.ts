import { spawn } from 'node:child_process';
import { dirname, posix } from 'node:path';
import type { Emit } from '@ai-factory/shared';
import type { ExecOptions, FileBundle, Runner, RunnerHealth, Workspace, WorkspaceSpec } from './types';
import { packTar, unpackTar } from './tar';
import { AbortError, abortableSleep, errorMessage } from '../util';

const dec = new TextDecoder();

/** The folder of the run in the container. All paths of copyIn and copyOut are relative to it. */
export const WORK_DIR = '/work';
const LABEL = 'ai-factory.run';
/** The Docker daemon of a run with "docker: true". The workspace finds it by the network alias "docker". */
export const DIND_IMAGE = 'docker:29.9.2-dind';
const DIND_ALIAS = 'docker';
const DIND_READY_SECONDS = 60;

interface DockerCall {
  input?: Uint8Array;
  /** Values for "-e NAME" options. The values go only to the environment of the docker client, not to the arguments. */
  env?: Record<string, string>;
  signal?: AbortSignal;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
}

interface DockerResult {
  exitCode: number;
  stdout: Uint8Array;
  stderr: string;
}

/** Splits a stream into lines and calls the function for each complete line. */
function lineSplitter(onLine: (line: string) => void) {
  let rest = '';
  return {
    push(chunk: Buffer) {
      const parts = (rest + chunk.toString('utf8')).split('\n');
      rest = parts.pop() ?? '';
      for (const p of parts) onLine(p.replace(/\r$/, ''));
    },
    end() {
      if (rest) onLine(rest);
      rest = '';
    },
  };
}

/**
 * A runner that starts one Docker container for each run.
 * It uses the docker command. The host is "local" or "ssh://user@host": only DOCKER_HOST changes.
 * It shares no folders with the factory. Files go in and out as tar streams through "docker cp".
 * Named volumes stay on the runner host. They keep build caches, not factory files.
 */
export class DockerRunner implements Runner {
  readonly type = 'docker';

  constructor(
    readonly name: string,
    readonly host: string,
    readonly slots: number,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  private call(args: string[], opts: DockerCall = {}): Promise<DockerResult> {
    const env: NodeJS.ProcessEnv = { ...this.env, ...opts.env };
    if (this.host !== 'local') env.DOCKER_HOST = this.host;
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) return reject(new AbortError());
      const child = spawn('docker', args, {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const out: Buffer[] = [];
      let stderr = '';
      const stdoutLines = opts.onStdout ? lineSplitter(opts.onStdout) : null;
      const stderrLines = opts.onStderr ? lineSplitter(opts.onStderr) : null;
      child.stdout.on('data', (c: Buffer) => {
        if (stdoutLines) stdoutLines.push(c);
        else out.push(c);
      });
      child.stderr.on('data', (c: Buffer) => {
        if (stderr.length < 64_000) stderr += c.toString('utf8');
        stderrLines?.push(c);
      });
      const onAbort = () => child.kill('SIGTERM');
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', (err) => reject(new Error(`Cannot start the docker command: ${err.message}`)));
      child.on('close', (code) => {
        opts.signal?.removeEventListener('abort', onAbort);
        stdoutLines?.end();
        stderrLines?.end();
        resolve({
          exitCode: code ?? 1,
          stdout: new Uint8Array(Buffer.concat(out)),
          stderr,
        });
      });
      child.stdin.on('error', () => undefined);
      if (opts.input) child.stdin.end(opts.input);
      else child.stdin.end();
    });
  }

  private async must(args: string[], opts: DockerCall = {}): Promise<DockerResult> {
    const r = await this.call(args, opts);
    if (r.exitCode !== 0) throw new Error(`docker ${args[0]} failed (exit code ${r.exitCode}): ${r.stderr.trim()}`);
    return r;
  }

  async start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace> {
    if (signal?.aborted) throw new AbortError();
    try {
      return await this.startRun(spec, emit, signal);
    } catch (err) {
      // No signal: the cleanup also runs after a cancel. A cleanup error must not hide the first error.
      try {
        await this.removeRun(spec.runId);
      } catch (cleanupErr) {
        emit('runner', {
          type: 'log',
          level: 'warn',
          text: `Cannot remove the containers of the failed start: ${errorMessage(cleanupErr)}`,
        });
      }
      throw err;
    }
  }

  private async startRun(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal): Promise<Workspace> {
    const name = `factory-${spec.taskId}-${spec.runId.slice(0, 8)}`;
    const labels = ['--label', `${LABEL}=${spec.runId}`, '--label', `ai-factory.task=${spec.taskId}`];
    const args = ['run', '--detach', '--init', '--name', name, ...labels, '--workdir', WORK_DIR];
    for (const v of spec.volumes ?? []) args.push('--volume', `${v.name}:${v.path}`);
    // "-e NAME" takes the value from the environment of the docker client. The value is not in the arguments.
    for (const key of Object.keys(spec.env)) args.push('--env', key);
    if (spec.docker) {
      await this.startDind(name, labels, emit, signal);
      // Literal values: they are not secrets, and DOCKER_HOST must not go to the environment of the docker client.
      args.push(
        '--network',
        name,
        '--env',
        `DOCKER_HOST=tcp://${DIND_ALIAS}:2375`,
        '--env',
        `TESTCONTAINERS_HOST_OVERRIDE=${DIND_ALIAS}`,
      );
    }
    args.push(spec.image, 'sleep', 'infinity');

    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Starting container ${name} (image ${spec.image}) on ${this.host}.`,
    });
    const r = await this.call(args, { env: spec.env, signal });
    if (signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      const hint = /No such image|pull access denied|not found/i.test(r.stderr)
        ? ' Build the image with "pnpm images".'
        : '';
      throw new Error(`Cannot start the container: ${r.stderr.trim()}${hint}`);
    }
    const id = dec.decode(r.stdout).trim().slice(0, 12);
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Started container ${id}.`,
    });
    return { id, runner: this.name, runId: spec.runId };
  }

  /**
   * Starts the Docker daemon of a run: a network with the name of the run and a docker:dind container in it.
   * The daemon listens on tcp://docker:2375 with no TLS. Only the containers of this network can connect.
   * The images that the tests pull stay in the anonymous volume of the sidecar. "remove" deletes it.
   */
  private async startDind(name: string, labels: string[], emit: Emit, signal?: AbortSignal): Promise<void> {
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Starting the Docker daemon of the run (${DIND_IMAGE}).`,
    });
    await this.must(['network', 'create', ...labels, name], { signal });
    if (signal?.aborted) throw new AbortError();
    await this.must(
      [
        'run',
        '--detach',
        '--privileged',
        '--name',
        `${name}-docker`,
        ...labels,
        '--network',
        name,
        '--network-alias',
        DIND_ALIAS,
        '--env',
        'DOCKER_TLS_CERTDIR=',
        DIND_IMAGE,
      ],
      { signal },
    );
    if (signal?.aborted) throw new AbortError();
    for (let i = 0; i < DIND_READY_SECONDS; i++) {
      const r = await this.call(['exec', `${name}-docker`, 'docker', 'version', '--format', '{{.Server.Version}}'], {
        signal,
      });
      if (signal?.aborted) throw new AbortError();
      if (r.exitCode === 0) {
        emit('runner', {
          type: 'log',
          level: 'info',
          text: `The Docker daemon of the run is ready (Docker ${dec.decode(r.stdout).trim()}).`,
        });
        return;
      }
      // A stopped sidecar never gets ready: do not wait for the limit.
      let detail = '';
      try {
        const s = await this.call(['inspect', '-f', '{{.State.Running}}', `${name}-docker`], { signal });
        if (signal?.aborted) throw new AbortError();
        if (s.exitCode !== 0) detail = s.stderr.trim();
        else if (dec.decode(s.stdout).trim() === 'false') detail = 'The container is not running.';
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

  /** Removes all containers and the network of a run: the workspace and the Docker sidecar. */
  private async removeRun(runId: string): Promise<void> {
    const filter = `label=${LABEL}=${runId}`;
    const out = dec.decode(
      (await this.must(['ps', '--all', '--filter', filter, '--format', '{{.ID}}\t{{.Networks}}'])).stdout,
    );
    const rows = out
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t') as [string, string?]);
    const ids = rows.map(([id]) => id);
    if (ids.length) {
      const r = await this.call(['rm', '--force', '--volumes', ...ids]);
      if (r.exitCode !== 0 && !/No such container/i.test(r.stderr))
        throw new Error(`docker rm failed: ${r.stderr.trim()}`);
    }
    // A run with no Docker daemon is only on the network "bridge". Look for the run network only if it can exist.
    const onOwnNetwork = rows.some(([, nets]) =>
      (nets ?? '').split(',').some((n) => n.trim() !== '' && n.trim() !== 'bridge'),
    );
    if (ids.length && !onOwnNetwork) return;
    const nets = dec
      .decode((await this.must(['network', 'ls', '--quiet', '--filter', filter])).stdout)
      .split('\n')
      .filter(Boolean);
    if (nets.length) {
      const r = await this.call(['network', 'rm', ...nets]);
      if (r.exitCode !== 0 && !/No such network|not found/i.test(r.stderr))
        throw new Error(`docker network rm failed: ${r.stderr.trim()}`);
    }
  }

  async copyIn(ws: Workspace, files: FileBundle, mode?: number): Promise<void> {
    if (Object.keys(files).length === 0) return;
    // "-a" keeps the owner from the tar headers (uid 1000, the user "agent" of the agent images).
    await this.must(['cp', '-a', '-', `${ws.id}:${WORK_DIR}`], {
      input: packTar(files, mode),
    });
  }

  async exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }> {
    if (opts.signal.aborted) throw new AbortError();
    const args = ['exec', '--workdir', WORK_DIR];
    for (const key of Object.keys(opts.env ?? {})) args.push('--env', key);
    args.push(ws.id, ...cmd);
    const onAbort = () => {
      // Killing the docker client does not stop the process in the container. Stop the container.
      void this.call(['kill', ws.id]).catch(() => undefined);
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const r = await this.call(args, {
        env: opts.env,
        signal: opts.signal,
        onStdout: opts.onStdout ?? (() => undefined),
        onStderr: opts.onStderr ?? (() => undefined),
      });
      return { exitCode: r.exitCode };
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
    }
  }

  async copyOut(ws: Workspace, paths: string[]): Promise<FileBundle> {
    const out: FileBundle = {};
    for (const path of paths) {
      const r = await this.call(['cp', `${ws.id}:${posix.join(WORK_DIR, path)}`, '-']);
      if (r.exitCode !== 0) {
        if (/Could not find|No such/i.test(r.stderr)) continue;
        throw new Error(`docker cp failed: ${r.stderr.trim()}`);
      }
      // The tar entries start with the last part of the path: "spec.md" or "out/spec.md".
      const base = dirname(path) === '.' ? '' : dirname(path);
      for (const [entry, content] of Object.entries(unpackTar(r.stdout))) {
        out[base ? posix.join(base, entry) : entry] = content;
      }
    }
    return out;
  }

  /**
   * Removes all containers and the network with the label of the run: the workspace and, if the run has them, its
   * Docker sidecar.
   */
  async remove(ws: Workspace): Promise<void> {
    await this.removeRun(ws.runId);
  }

  async listOrphans(activeRunIds: Set<string>): Promise<Workspace[]> {
    const rows = async (args: string[]) =>
      dec
        .decode((await this.must(args)).stdout)
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t') as [string, string]);
    const containers = await rows([
      'ps',
      '--all',
      '--filter',
      `label=${LABEL}`,
      '--format',
      `{{.ID}}\t{{.Label "${LABEL}"}}`,
    ]);
    // A network of a run with no container: the run stopped between "network create" and the start of the sidecar.
    // "remove" of a workspace also removes the network of its run.
    const networks = await rows([
      'network',
      'ls',
      '--filter',
      `label=${LABEL}`,
      '--format',
      `{{.Name}}\t{{.Label "${LABEL}"}}`,
    ]);
    const withContainer = new Set(containers.map(([, runId]) => runId));
    return [...containers, ...networks.filter(([, runId]) => !withContainer.has(runId))]
      .filter(([, runId]) => !activeRunIds.has(runId))
      .map(([id, runId]) => ({ id, runner: this.name, runId }));
  }

  async health(): Promise<RunnerHealth> {
    try {
      const r = await this.call(['version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}']);
      if (r.exitCode !== 0)
        return {
          ok: false,
          detail: r.stderr.trim() || 'docker version failed',
        };
      return { ok: true, detail: `Docker ${dec.decode(r.stdout).trim()}` };
    } catch (err) {
      return { ok: false, detail: errorMessage(err) };
    }
  }
}
