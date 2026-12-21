import { dirname, posix } from 'node:path';
import type { Emit } from '@ai-factory/shared';
import {
  type CopyInOptions,
  type CopyOutOptions,
  type DetachedOptions,
  type ExecOptions,
  type FileBundle,
  type FollowOptions,
  type LockToolsOptions,
  RUN_DIR,
  type Runner,
  type RunnerHealth,
  TOOLS_DIR,
  type ToolLock,
  type ToolsSpec,
  type Workspace,
  type WorkspaceSpec,
  type WorkspaceState,
} from './types';
import { parseLockFile } from './tool-lock-file';
import { packTar, unpackTar } from './tar';
import { runProcess } from '../process';
import { AbortError, abortableSleep, errorMessage } from '../util';

const dec = new TextDecoder();

const WORK_DIR = '/work';
const LABEL = 'ai-factory.run';
const DIND_IMAGE = 'docker:29.9.2-dind';
const DIND_ALIAS = 'docker';
const DIND_READY_SECONDS = 60;
const STDERR_LIMIT = 64_000;
const FOLLOW_IDLE_LIMIT = 10;
const AGENT_UID = 1000;
const TOOLS_OUT = '/out';
const TOOLS_PROJECT = '/tmp/factory-tools';
const SIDE_CONTAINERS = ['-docker', '-tools'];

export const TOOLS_SCRIPT = [
  'set -eu',
  `exec 9>${TOOLS_DIR}/.factory-lock`,
  // why: mise does not wait for a parallel install of an aqua tool, so a second install can end before the files are there.
  'flock 9',
  `mkdir -p ${TOOLS_PROJECT}`,
  `cd ${TOOLS_PROJECT}`,
  'printf "%s" "$FACTORY_TOOLS" > mise.toml',
  'printf "%s" "$FACTORY_TOOLS_LOCK" > mise.lock',
  'mise install >&2',
  'for t in "$@"; do',
  '  p=$(mise where "$t")',
  `  d=${TOOLS_OUT}/$(dirname "\${p#${TOOLS_DIR}/}")`,
  '  mkdir -p "$d"',
  '  case "$t" in',
  '    rust|core:rust)',
  '      v=$(basename "$p")',
  '      tc=""',
  `      for c in ${TOOLS_DIR}/rustup/toolchains/"$v"-*; do [ -d "$c" ] && tc="$c" && break; done`,
  '      if [ -z "$tc" ]; then echo "Cannot find the Rust toolchain $v in the tool cache." >&2; exit 1; fi',
  `      mkdir -p ${TOOLS_OUT}/rustup/toolchains ${TOOLS_OUT}/cargo`,
  `      cp -a "$tc" ${TOOLS_OUT}/rustup/toolchains/`,
  `      rm -rf "${TOOLS_OUT}/rustup/toolchains/$(basename "$tc")/share/doc"`,
  `      cp -a ${TOOLS_DIR}/rustup/settings.toml ${TOOLS_OUT}/rustup/`,
  `      cp -a ${TOOLS_DIR}/cargo/bin ${TOOLS_OUT}/cargo/`,
  '      cp -a "$p" "$d/"',
  '      ;;',
  '    *)',
  '      cp -a "$p" "$d/"',
  '      for l in "$(dirname "$p")"/*; do',
  '        if [ -L "$l" ] && [ "$(readlink -f "$l")" = "$p" ]; then cp -a "$l" "$d/"; fi',
  '      done',
  '      ;;',
  '  esac',
  'done',
  `chown -R ${AGENT_UID}:${AGENT_UID} ${TOOLS_OUT}`,
  'path=$(mise bin-paths | paste -sd: -)',
  'case "$(uname -m)" in x86_64) platform=linux-x64 ;; aarch64) platform=linux-arm64 ;; *) platform=$(uname -m) ;; esac',
  `mise env --json | jq -c --arg path "$path" --arg platform "$platform" '{path: $path, platform: $platform, env: del(.PATH)}'`,
].join('\n');

const LOCK_SCRIPT = [
  'set -eu',
  `mkdir -p ${TOOLS_PROJECT}`,
  `cd ${TOOLS_PROJECT}`,
  'printf "%s" "$FACTORY_TOOLS" > mise.toml',
  'mise lock --platform linux-x64,linux-arm64 $FACTORY_LOCK_FLAGS >&2',
  'cat mise.lock',
].join('\n');

export function parseToolsPlatform(stdout: string): string {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  try {
    const parsed = JSON.parse(last) as { platform?: unknown };
    return typeof parsed.platform === 'string' ? parsed.platform : '';
  } catch {
    return '';
  }
}

export function lockMismatchError(stderr: string, tools: string[], lockPage: string): Error | null {
  const line = stderr
    .trim()
    .split('\n')
    .filter((l) => /checksum|lockfile/i.test(l))
    .at(-1);
  if (line === undefined) return null;
  const named = tools.find((t) => line.includes(t));
  return new Error(`The tool ${named ?? tools.join(', ')} does not match its lock: ${line.trim()}. See ${lockPage}.`);
}

export function toolsToml(tools: Record<string, string>): string {
  const lines = Object.entries(tools).map(([name, version]) => `${JSON.stringify(name)} = ${JSON.stringify(version)}`);
  return ['[tools]', ...lines, ''].join('\n');
}

export function parseToolsEnv(stdout: string, imagePath: string): Record<string, string> {
  const last = stdout.trim().split('\n').at(-1) ?? '';
  let parsed: { path?: unknown; env?: unknown };
  try {
    parsed = JSON.parse(last);
  } catch {
    throw new Error(`The installer gave no tool environment: ${last.slice(0, 500)}`);
  }
  const env: Record<string, string> = {};
  const values = parsed.env && typeof parsed.env === 'object' ? Object.entries(parsed.env) : [];
  for (const [key, value] of values) {
    if (typeof value === 'string' && /^[A-Z_][A-Z0-9_]*$/.test(key) && !key.startsWith('MISE_')) env[key] = value;
  }
  const toolPath = typeof parsed.path === 'string' ? parsed.path : '';
  env.PATH = [toolPath, imagePath].filter(Boolean).join(':');
  return env;
}

const RUST_BACKEND = 'core:rust';
const CARGO_BIN = `${TOOLS_DIR}/cargo/bin`;

export function rustToolEnv(
  lock: ToolLock[],
  env: Record<string, string>,
  vars: Record<string, string>,
): Record<string, string> {
  const rust = lock.find((l) => l.backend === RUST_BACKEND);
  if (!rust) return env;
  const out: Record<string, string> = {
    ...env,
    RUSTUP_HOME: `${TOOLS_DIR}/rustup`,
    CARGO_HOME: `${TOOLS_DIR}/cargo`,
    RUSTUP_TOOLCHAIN: rust.version,
  };
  if ('CARGO_HOME' in vars) delete out.CARGO_HOME;
  const rest = (env.PATH ?? '').split(':').filter((p) => p && p !== CARGO_BIN);
  out.PATH = [CARGO_BIN, ...rest].join(':');
  return out;
}

interface InstalledTools {
  volume: string;
  env: Record<string, string>;
}

const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

class TimedOutError extends Error {}

interface DockerCall {
  input?: Uint8Array;
  env?: Record<string, string>;
  signal?: AbortSignal;
  timeout?: boolean;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
}

interface DockerResult {
  exitCode: number;
  stdout: Uint8Array;
  stderr: string;
}

export class DockerRunner implements Runner {
  readonly type = 'docker';

  constructor(
    readonly name: string,
    readonly host: string,
    readonly slots: number,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly pull: 'always' | 'missing' | 'never',
    private readonly commandSeconds: number,
  ) {}

  private call(args: string[], opts: DockerCall = {}): Promise<DockerResult> {
    const env: NodeJS.ProcessEnv = { ...this.env, ...opts.env };
    if (this.host !== 'local') env.DOCKER_HOST = this.host;
    return runProcess('docker', args, {
      env,
      stdin: opts.input ?? '',
      signal: opts.signal,
      timeoutMs: opts.timeout === false ? undefined : this.commandSeconds * 1000,
      onStdout: opts.onStdout,
      onStderr: opts.onStderr,
      stderrLimit: STDERR_LIMIT,
    })
      .then((r) => {
        if (r.timedOut) {
          const lastLines = r.stderr.trim().split('\n').slice(-5).join('\n');
          throw new TimedOutError(
            `docker ${args.slice(0, 2).join(' ')} did not end in ${this.commandSeconds} s on runner ${this.name}: ${lastLines}`,
          );
        }
        return { exitCode: r.exitCode, stdout: new Uint8Array(r.stdout), stderr: r.stderr };
      })
      .catch((err) => {
        throw err instanceof AbortError || err instanceof TimedOutError
          ? err
          : new Error(`Cannot start the docker command: ${err.message}`);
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
    const args = ['run', `--pull=${this.pull}`, '--detach', '--init', '--name', name, ...labels, '--workdir', WORK_DIR];
    for (const v of spec.volumes ?? []) args.push('--volume', `${v.name}:${v.path}`);
    for (const key of Object.keys(spec.env)) args.push('--env', key);
    for (const [key, value] of Object.entries(spec.vars ?? {})) args.push('--env', `${key}=${value}`);
    if (spec.tools) {
      const tools = await this.installTools(name, labels, spec.image, spec.tools, spec.vars ?? {}, emit, signal);
      args.push('--volume', `${tools.volume}:${TOOLS_DIR}`);
      for (const [key, value] of Object.entries(tools.env)) args.push('--env', `${key}=${value}`);
    }
    if (spec.docker) {
      await this.startDind(name, labels, emit, signal);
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
    const r = await this.call(args, { env: spec.env, signal, timeout: false });
    if (signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      const hint = /No such image|pull access denied|not found/i.test(r.stderr)
        ? ' Build the image with "pnpm images", or check the image name in factory.yaml.'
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

  private async installTools(
    name: string,
    labels: string[],
    image: string,
    spec: ToolsSpec,
    vars: Record<string, string>,
    emit: Emit,
    signal?: AbortSignal,
  ): Promise<InstalledTools> {
    if (!spec.lock) throw new Error('Cannot install the tools: the run has no lock for them.');
    const names = Object.keys(spec.tools);
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Installing the tools with ${spec.image}: ${names.map((t) => `${t}@${spec.tools[t]}`).join(', ')}.`,
    });
    const started = Date.now();
    const imagePath = await this.must(
      ['run', '--rm', `--pull=${this.pull}`, '--entrypoint', 'printenv', image, 'PATH'],
      {
        signal,
        timeout: false,
      },
    );
    if (signal?.aborted) throw new AbortError();
    const volume = `${name}-tools`;
    await this.must(['volume', 'create', ...labels, volume], { signal });
    if (signal?.aborted) throw new AbortError();
    const r = await this.call(
      [
        'run',
        '--rm',
        `--pull=${this.pull}`,
        '--name',
        volume,
        ...labels,
        '--user',
        'root',
        '--workdir',
        '/',
        '--volume',
        `${spec.volume}:${TOOLS_DIR}`,
        '--volume',
        `${volume}:${TOOLS_OUT}`,
        '--env',
        `MISE_DATA_DIR=${TOOLS_DIR}`,
        '--env',
        `MISE_CACHE_DIR=${TOOLS_DIR}/cache`,
        '--env',
        `MISE_RUSTUP_HOME=${TOOLS_DIR}/rustup`,
        '--env',
        `MISE_CARGO_HOME=${TOOLS_DIR}/cargo`,
        '--env',
        'MISE_YES=1',
        '--env',
        'MISE_LOCKED=1',
        '--env',
        `MISE_TRUSTED_CONFIG_PATHS=${TOOLS_PROJECT}`,
        '--env',
        `FACTORY_TOOLS=${toolsToml(spec.tools)}`,
        '--env',
        `FACTORY_TOOLS_LOCK=${spec.lock}`,
        '--entrypoint',
        'sh',
        spec.image,
        '-c',
        TOOLS_SCRIPT,
        'sh',
        ...names,
      ],
      { signal, timeout: false },
    );
    if (signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      const mismatch = lockMismatchError(r.stderr, names, spec.lockPage);
      if (mismatch) throw mismatch;
      const lastLines = r.stderr.trim().split('\n').slice(-10).join('\n');
      throw new Error(`Cannot install the tools (exit code ${r.exitCode}): ${lastLines}`);
    }
    const out = dec.decode(r.stdout);
    const locks = parseLockFile(spec.lock, spec.tools);
    const env = rustToolEnv(locks, parseToolsEnv(out, dec.decode(imagePath.stdout).trim()), vars);
    const platform = parseToolsPlatform(out);
    for (const l of locks) {
      const checksum = l.backend === RUST_BACKEND ? 'checked by rustup' : l.platforms[platform]?.checksum;
      emit('runner', {
        type: 'log',
        level: 'info',
        text: `Installed ${l.tool} ${l.version} (${typeof checksum === 'string' ? checksum : 'no checksum'})`,
      });
    }
    emit('runner', {
      type: 'log',
      level: 'info',
      text: `Installed the tools in ${Math.round((Date.now() - started) / 1000)} s.`,
    });
    return { volume, env };
  }

  async lockTools(image: string, tools: Record<string, string>, opts: LockToolsOptions): Promise<ToolLock[]> {
    const r = await this.call(
      [
        'run',
        '--rm',
        `--pull=${this.pull}`,
        '--label',
        'ai-factory.lock=tools',
        '--workdir',
        '/',
        '--env',
        'MISE_YES=1',
        '--env',
        `MISE_TRUSTED_CONFIG_PATHS=${TOOLS_PROJECT}`,
        '--env',
        `FACTORY_TOOLS=${toolsToml(tools)}`,
        '--env',
        `FACTORY_LOCK_FLAGS=${opts.bump ? '--bump' : ''}`,
        '--entrypoint',
        'sh',
        image,
        '-c',
        LOCK_SCRIPT,
      ],
      { signal: opts.signal, timeout: false },
    );
    if (opts.signal?.aborted) throw new AbortError();
    if (r.exitCode !== 0) {
      const lastLines = r.stderr.trim().split('\n').slice(-10).join('\n');
      throw new Error(`Cannot lock the tools (exit code ${r.exitCode}): ${lastLines}`);
    }
    return parseLockFile(dec.decode(r.stdout), tools);
  }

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
      { signal, timeout: false },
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
    const onOwnNetwork = rows.some(([, nets]) =>
      (nets ?? '').split(',').some((n) => n.trim() !== '' && n.trim() !== 'bridge'),
    );
    if (!ids.length || onOwnNetwork) await this.removeLabeled('network', filter, /No such network|not found/i);
    await this.removeLabeled('volume', filter, /No such volume|not found/i);
  }

  private async removeLabeled(kind: 'network' | 'volume', filter: string, missing: RegExp): Promise<void> {
    const names = dec
      .decode((await this.must([kind, 'ls', '--quiet', '--filter', filter])).stdout)
      .split('\n')
      .filter(Boolean);
    if (!names.length) return;
    const r = await this.call([kind, 'rm', ...names]);
    if (r.exitCode !== 0 && !missing.test(r.stderr)) throw new Error(`docker ${kind} rm failed: ${r.stderr.trim()}`);
  }

  async copyIn(ws: Workspace, files: FileBundle, opts: CopyInOptions = {}): Promise<void> {
    if (Object.keys(files).length === 0) return;
    const r = await this.call(['cp', '-a', '-', `${ws.id}:${WORK_DIR}`], {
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
      void this.call(['kill', ws.id]).catch(() => undefined);
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const r = await this.call(args, {
        env: opts.env,
        signal: opts.signal,
        timeout: false,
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
    const script = [
      `mkdir -p ${RUN_DIR}`,
      `echo $$ > ${RUN_DIR}/pid`,
      `${cmd.map(quote).join(' ')} > ${RUN_DIR}/stream.jsonl 2> ${RUN_DIR}/stderr.log`,
      `echo $? > ${RUN_DIR}/exit.tmp`,
      `mv ${RUN_DIR}/exit.tmp ${RUN_DIR}/exit`,
    ].join('; ');
    const args = ['exec', '--detach', '--workdir', WORK_DIR];
    for (const key of Object.keys(opts.env ?? {})) args.push('--env', key);
    args.push(ws.id, 'sh', '-c', script);
    await this.must(args, { env: opts.env, signal: opts.signal });
  }

  private async tailLines(ws: Workspace, from: number, follow: boolean, o: FollowOptions): Promise<number> {
    let next = from;
    const waitForPid = `while [ ! -s ${RUN_DIR}/pid ]; do sleep 0.2; done`;
    const tail = follow
      ? `${waitForPid}; exec tail -n +${from} -F --pid=$(cat ${RUN_DIR}/pid) ${RUN_DIR}/stream.jsonl`
      : `[ -e ${RUN_DIR}/stream.jsonl ] && exec tail -n +${from} ${RUN_DIR}/stream.jsonl; exit 0`;
    await this.call(['exec', ws.id, 'sh', '-c', tail], {
      signal: o.signal,
      timeout: false,
      onStdout: (line) => o.onStdout(line, next++),
      onStderr: () => undefined,
    });
    return next;
  }

  async follow(ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }> {
    let next = opts.fromLine;
    let idle = 0;
    for (;;) {
      if (opts.signal.aborted) throw new AbortError();
      const before = next;
      next = await this.tailLines(ws, next, true, { ...opts, fromLine: next });
      next = await this.tailLines(ws, next, false, { ...opts, fromLine: next });
      const exit = await this.call(['exec', ws.id, 'cat', `${RUN_DIR}/exit`], { signal: opts.signal });
      if (exit.exitCode === 0) return { exitCode: Number(dec.decode(exit.stdout).trim()) };
      idle = next === before ? idle + 1 : 0;
      if (idle >= FOLLOW_IDLE_LIMIT)
        throw new Error(`The agent process of ${ws.id} gave no exit code and no output: ${exit.stderr.trim()}`);
      await abortableSleep(1000, opts.signal);
    }
  }

  async inspect(runId: string): Promise<WorkspaceState> {
    const out = dec.decode(
      (
        await this.must([
          'ps',
          '--all',
          '--filter',
          `label=${LABEL}=${runId}`,
          '--format',
          '{{.ID}}\t{{.Names}}\t{{.State}}',
        ])
      ).stdout,
    );
    const row = out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t') as [string, string, string])
      .find(([, name]) => !SIDE_CONTAINERS.some((suffix) => name.endsWith(suffix)));
    if (!row) return { workspace: null, started: false, exited: false };
    const workspace = { id: row[0], runner: this.name, runId };
    if (row[2] !== 'running') return { workspace, started: false, exited: false };
    const probe = await this.call([
      'exec',
      row[0],
      'sh',
      '-c',
      `[ -e ${RUN_DIR}/stream.jsonl ] && echo started; [ -e ${RUN_DIR}/exit ] && echo exited; exit 0`,
    ]);
    const words = dec.decode(probe.stdout).split(/\s+/);
    return { workspace, started: words.includes('started'), exited: words.includes('exited') };
  }

  async copyOut(ws: Workspace, paths: string[], opts: CopyOutOptions = {}): Promise<FileBundle> {
    const out: FileBundle = {};
    for (const path of paths) {
      const r = await this.call(['cp', `${ws.id}:${posix.join(WORK_DIR, path)}`, '-'], { signal: opts.signal });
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
    const networks = await rows([
      'network',
      'ls',
      '--filter',
      `label=${LABEL}`,
      '--format',
      `{{.Name}}\t{{.Label "${LABEL}"}}`,
    ]);
    const volumes = await rows([
      'volume',
      'ls',
      '--filter',
      `label=${LABEL}`,
      '--format',
      `{{.Name}}\t{{.Label "${LABEL}"}}`,
    ]);
    const seen = new Set(containers.map(([, runId]) => runId));
    const extra = [...networks, ...volumes].filter(([, runId]) => {
      if (seen.has(runId)) return false;
      seen.add(runId);
      return true;
    });
    return [...containers, ...extra]
      .filter(([, runId]) => !activeRunIds.has(runId))
      .map(([id, runId]) => ({ id, runner: this.name, runId }));
  }

  async health(signal?: AbortSignal): Promise<RunnerHealth> {
    try {
      const r = await this.call(['version', '--format', '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}'], {
        signal,
      });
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
