import { dirname, posix } from 'node:path';
import type { Emit } from '@ai-factory/shared';
import type { FileBundle } from '../files/bundle';
import { packTar, unpackTar } from '../files/tar';
import { loadScript } from '../scripts';
import { AbortError, errorMessage } from '../util';
import { DockerCli, type PullPolicy, stdoutText } from './docker-cli';
import { DIND_ALIAS, startDind } from './docker-dind';
import { DockerDisk } from './docker-disk';
import { ImageBuilds } from './docker-image-build';
import { findRunContainer, listLabeledRuns, removeRun, runLabel, TASK_LABEL } from './docker-objects';
import { followStream } from './docker-stream';
import { type InstalledTools, installTools, lockTools } from './docker-tools';
import {
  type CopyInOptions,
  type CopyOutOptions,
  type DetachedOptions,
  type ExecOptions,
  type FollowOptions,
  type LockToolsOptions,
  RUN_DIR,
  removeLimit,
  type Runner,
  type RunnerHealth,
  type SetupProgress,
  LOG_CONFLICT_ABORT,
  SHUTDOWN_ABORT,
  TOOLS_DIR,
  type ToolLock,
  type ToolsSpec,
  type Workspace,
  type WorkspaceSpec,
  type WorkspaceState,
} from './types';

export { type InstalledTools, runLabel };

const WORK_DIR = '/work';
const RUN_DETACHED_SCRIPT = loadScript('run-detached.sh', { RUN_DIR });
const PROBE_RUN_SCRIPT = loadScript('probe-run.sh', { RUN_DIR });

export interface DockerRunnerOptions {
  env?: NodeJS.ProcessEnv;
  pull: PullPolicy;
  commandSeconds: number;
  setupSeconds: number;
  builds?: ImageBuilds;
}

export class DockerRunner implements Runner {
  readonly type = 'docker';
  private readonly cli: DockerCli;
  private readonly pull: PullPolicy;
  private readonly builds: ImageBuilds;
  readonly setupSeconds: number;
  readonly disk: DockerDisk;

  constructor(
    readonly name: string,
    readonly host: string,
    readonly slots: number,
    { env = process.env, pull, commandSeconds, setupSeconds, builds = new ImageBuilds() }: DockerRunnerOptions,
  ) {
    this.pull = pull;
    this.builds = builds;
    this.setupSeconds = setupSeconds;
    this.cli = new DockerCli(name, host, env, commandSeconds);
    this.disk = new DockerDisk(this.cli, name, host, pull, builds);
  }

  async start(spec: WorkspaceSpec, emit: Emit, signal?: AbortSignal, onSetup?: SetupProgress): Promise<Workspace> {
    if (signal?.aborted) throw new AbortError();
    try {
      return await this.startRun(spec, emit, signal, onSetup);
    } catch (err) {
      try {
        await removeRun(this.cli, spec.runId, removeLimit());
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

  private async startRun(
    spec: WorkspaceSpec,
    emit: Emit,
    signal?: AbortSignal,
    onSetup?: SetupProgress,
  ): Promise<Workspace> {
    if (!spec.build) return this.startContainer(spec, this.pull, emit, signal, onSetup);
    const release = this.builds.reserve(this.host, spec.image);
    try {
      const request = {
        cli: this.cli,
        host: this.host,
        runner: this.name,
        pull: this.pull,
        image: spec.image,
        build: spec.build,
      };
      await this.builds.ensure(request, { emit, onSetup }, signal);
      return await this.startContainer(spec, 'never', emit, signal, onSetup);
    } finally {
      release();
    }
  }

  private async startContainer(
    spec: WorkspaceSpec,
    imagePull: PullPolicy,
    emit: Emit,
    signal?: AbortSignal,
    onSetup?: SetupProgress,
  ): Promise<Workspace> {
    const name = `factory-${spec.taskId}-${spec.runId.slice(0, 8)}`;
    const labels = [...runLabel(spec.runId), '--label', `${TASK_LABEL}=${spec.taskId}`];
    const args = ['run', `--pull=${imagePull}`, '--detach', '--init', '--name', name, ...labels, '--workdir', WORK_DIR];
    for (const v of spec.volumes ?? []) args.push('--volume', `${v.name}:${v.path}`);
    for (const key of Object.keys(spec.env)) args.push('--env', key);
    for (const [key, value] of Object.entries(spec.vars ?? {})) args.push('--env', `${key}=${value}`);
    if (spec.tools) {
      onSetup?.('tools_install');
      const tools = await installTools(
        this.cli,
        this.pull,
        name,
        labels,
        spec.image,
        spec.tools,
        emit,
        signal,
        imagePull,
      );
      args.push('--volume', `${tools.volume}:${TOOLS_DIR}`);
      for (const [key, value] of Object.entries(tools.env)) args.push('--env', `${key}=${value}`);
    }
    if (spec.docker) {
      onSetup?.('docker_daemon');
      await startDind(this.cli, name, labels, emit, signal);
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
    onSetup?.('container');

    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Starting container ${name} (image ${spec.image}) on ${this.host}.`,
    });
    const r = await this.cli.call(args, { env: spec.env, signal, timeout: false });
    if (signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      const hint = /No such image|pull access denied|not found/i.test(r.stderr)
        ? ' Build the image with "pnpm images", or check the image name in factory.yaml.'
        : '';
      throw new Error(`Cannot start the container: ${r.stderr.trim()}${hint}`);
    }
    const id = stdoutText(r).trim().slice(0, 12);
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Started container ${id}.`,
    });
    return { id, runner: this.name, runId: spec.runId };
  }

  async installRunTools(runId: string, image: string, spec: ToolsSpec, signal: AbortSignal): Promise<InstalledTools> {
    return installTools(this.cli, this.pull, runId, runLabel(runId), image, spec, () => undefined, signal);
  }

  async copyIn(ws: Workspace, files: FileBundle, opts: CopyInOptions = {}): Promise<void> {
    if (Object.keys(files).length === 0) return;
    const r = await this.cli.call(['cp', '-a', '-', `${ws.id}:${WORK_DIR}`], {
      input: packTar(files, opts.mode),
      signal: opts.signal,
    });
    if (opts.signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) throw new Error(`docker cp failed (exit code ${r.exitCode}): ${r.stderr.trim()}`);
  }

  async exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }> {
    if (opts.signal.aborted) throw new AbortError();
    const args = ['exec', '--workdir', WORK_DIR];
    for (const key of Object.keys(opts.env ?? {})) args.push('--env', key);
    args.push(ws.id, ...cmd);
    const onAbort = () => {
      if (opts.signal.reason === SHUTDOWN_ABORT || opts.signal.reason === LOG_CONFLICT_ABORT) return;
      void this.cli.call(['kill', ws.id]).catch(() => undefined);
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const r = await this.cli.call(args, {
        env: opts.env,
        signal: opts.signal,
        timeout: false,
        pauseOutput: opts.waitForLog,
        onStdout: opts.onStdout ?? (() => undefined),
        onStderr: opts.onStderr ?? (() => undefined),
      });
      return { exitCode: r.exitCode };
    } finally {
      opts.signal.removeEventListener('abort', onAbort);
    }
  }

  async execDetached(ws: Workspace, cmd: string[], opts: DetachedOptions): Promise<void> {
    if (opts.signal.aborted) throw new AbortError();
    const args = ['exec', '--detach', '--workdir', WORK_DIR];
    for (const key of Object.keys(opts.env ?? {})) args.push('--env', key);
    args.push(ws.id, 'sh', '-c', RUN_DETACHED_SCRIPT, 'sh', ...cmd);
    await this.cli.must(args, { env: opts.env, signal: opts.signal });
  }

  async follow(ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }> {
    return followStream(this.cli, ws, opts);
  }

  async inspect(runId: string): Promise<WorkspaceState> {
    const found = await findRunContainer(this.cli, runId);
    if (!found) return { workspace: null, started: false, exited: false };
    const workspace = { id: found.id, runner: this.name, runId };
    if (found.state !== 'running') return { workspace, started: false, exited: false };
    const probe = await this.cli.call(['exec', found.id, 'sh', '-c', PROBE_RUN_SCRIPT]);
    const words = stdoutText(probe).split(/\s+/);
    return { workspace, started: words.includes('started'), exited: words.includes('exited') };
  }

  async copyOut(ws: Workspace, paths: string[], opts: CopyOutOptions = {}): Promise<FileBundle> {
    const out: FileBundle = {};
    for (const path of paths) {
      const r = await this.cli.call(['cp', `${ws.id}:${posix.join(WORK_DIR, path)}`, '-'], { signal: opts.signal });
      if (opts.signal?.aborted) throw new AbortError();
      if (r.exitCode !== 0) {
        if (/Could not find|No such/i.test(r.stderr)) continue;
        throw new Error(`docker cp failed: ${r.stderr.trim()}`);
      }
      const base = dirname(path) === '.' ? '' : dirname(path);
      for (const [entry, content] of Object.entries(unpackTar(r.stdout))) {
        out[base ? posix.join(base, entry) : entry] = content;
      }
    }
    return out;
  }

  async remove(ws: Workspace, signal?: AbortSignal): Promise<void> {
    await removeRun(this.cli, ws.runId, signal);
  }

  async listOrphans(activeRunIds: Set<string>): Promise<Workspace[]> {
    return (await listLabeledRuns(this.cli))
      .filter(({ runId }) => !activeRunIds.has(runId))
      .map(({ id, runId }) => ({ id, runner: this.name, runId }));
  }

  async lockTools(image: string, tools: Record<string, string>, opts: LockToolsOptions): Promise<ToolLock[]> {
    return lockTools(this.cli, this.pull, image, tools, opts);
  }

  async health(signal?: AbortSignal): Promise<RunnerHealth> {
    try {
      const r = await this.cli.call(['version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}'], {
        signal,
      });
      if (r.exitCode !== 0)
        return {
          ok: false,
          detail: r.stderr.trim() || 'docker version failed',
        };
      return { ok: true, detail: `Docker ${stdoutText(r).trim()}` };
    } catch (err) {
      return { ok: false, detail: errorMessage(err) };
    }
  }
}
