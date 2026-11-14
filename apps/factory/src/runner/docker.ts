import { spawn } from 'node:child_process';
import { dirname, posix } from 'node:path';
import type { Emit } from '@ai-factory/shared';
import type { ExecOptions, FileBundle, Runner, RunnerHealth, Workspace, WorkspaceSpec } from './types';
import { packTar, unpackTar } from './tar';
import { errorMessage } from '../util';

/** The folder of the run in the container. All paths of copyIn and copyOut are relative to it. */
export const WORK_DIR = '/work';
const LABEL = 'ai-factory.run';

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
      const child = spawn('docker', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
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
        resolve({ exitCode: code ?? 1, stdout: new Uint8Array(Buffer.concat(out)), stderr });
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

  async start(spec: WorkspaceSpec, emit: Emit): Promise<Workspace> {
    const name = `factory-${spec.taskId}-${spec.runId.slice(0, 8)}`;
    const args = [
      'run', '--detach', '--init',
      '--name', name,
      '--label', `${LABEL}=${spec.runId}`,
      '--label', `ai-factory.task=${spec.taskId}`,
      '--workdir', WORK_DIR,
    ];
    for (const v of spec.volumes ?? []) args.push('--volume', `${v.name}:${v.path}`);
    // "-e NAME" takes the value from the environment of the docker client. The value is not in the arguments.
    for (const key of Object.keys(spec.env)) args.push('--env', key);
    args.push(spec.image, 'sleep', 'infinity');

    emit('runner', { type: 'log', level: 'info', text: `Starting container ${name} (image ${spec.image}) on ${this.host}.` });
    const r = await this.call(args, { env: spec.env });
    if (r.exitCode !== 0) {
      const hint = /No such image|pull access denied|not found/i.test(r.stderr) ? ' Build the image with "pnpm images".' : '';
      throw new Error(`Cannot start the container: ${r.stderr.trim()}${hint}`);
    }
    const id = new TextDecoder().decode(r.stdout).trim().slice(0, 12);
    emit('runner', { type: 'log', level: 'info', text: `Started container ${id}.` });
    return { id, runner: this.name, runId: spec.runId };
  }

  async copyIn(ws: Workspace, files: FileBundle, mode?: number): Promise<void> {
    if (Object.keys(files).length === 0) return;
    // "-a" keeps the owner from the tar headers (uid 1000, the user "agent" of the agent images).
    await this.must(['cp', '-a', '-', `${ws.id}:${WORK_DIR}`], { input: packTar(files, mode) });
  }

  async exec(ws: Workspace, cmd: string[], opts: ExecOptions): Promise<{ exitCode: number }> {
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

  async remove(ws: Workspace): Promise<void> {
    const r = await this.call(['rm', '--force', '--volumes', ws.id]);
    if (r.exitCode !== 0 && !/No such container/i.test(r.stderr)) {
      throw new Error(`docker rm failed: ${r.stderr.trim()}`);
    }
  }

  async listOrphans(activeRunIds: Set<string>): Promise<Workspace[]> {
    const r = await this.must(['ps', '--all', '--filter', `label=${LABEL}`, '--format', `{{.ID}}\t{{.Label "${LABEL}"}}`]);
    return new TextDecoder()
      .decode(r.stdout)
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t') as [string, string])
      .filter(([, runId]) => !activeRunIds.has(runId))
      .map(([id, runId]) => ({ id, runner: this.name, runId }));
  }

  async health(): Promise<RunnerHealth> {
    try {
      const r = await this.call(['version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}']);
      if (r.exitCode !== 0) return { ok: false, detail: r.stderr.trim() || 'docker version failed' };
      return { ok: true, detail: `Docker ${new TextDecoder().decode(r.stdout).trim()}` };
    } catch (err) {
      return { ok: false, detail: errorMessage(err) };
    }
  }
}
