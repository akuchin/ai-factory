import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../process';
import { AbortError } from '../util';

const STDERR_LIMIT = 64_000;
const KILL_GRACE_MS = 5000;

const dec = new TextDecoder();

export type PullPolicy = 'always' | 'missing' | 'never';

const CLIENT_ENV = [
  'PATH',
  'HOME',
  'TMPDIR',
  'XDG_RUNTIME_DIR',
  'SSH_AUTH_SOCK',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
  'DOCKER_API_VERSION',
];

function clientEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(CLIENT_ENV.flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])));
  // why: buildx writes its state in DOCKER_CONFIG/buildx by default, and that folder is read-only.
  return { ...kept, BUILDX_CONFIG: join(tmpdir(), 'factory-buildx') };
}

class TimedOutError extends Error {}

interface DockerCall {
  input?: Uint8Array;
  env?: Record<string, string>;
  cleanEnv?: boolean;
  signal?: AbortSignal;
  timeout?: boolean;
  onStdout?: (line: string) => void;
  onStderr?: (line: string) => void;
  pauseOutput?: () => Promise<void> | null;
}

interface DockerResult {
  exitCode: number;
  stdout: Uint8Array;
  stderr: string;
}

export const stdoutText = (r: DockerResult): string => dec.decode(r.stdout);

export const stdoutRows = (r: DockerResult): string[][] =>
  stdoutText(r)
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));

export const lastLines = (text: string, count: number): string => text.trim().split('\n').slice(-count).join('\n');

export class DockerCli {
  constructor(
    private readonly name: string,
    private readonly host: string,
    private readonly env: NodeJS.ProcessEnv,
    private readonly commandSeconds: number,
  ) {}

  call(args: string[], opts: DockerCall = {}): Promise<DockerResult> {
    const env: NodeJS.ProcessEnv = { ...(opts.cleanEnv ? clientEnv(this.env) : this.env), ...opts.env };
    if (this.host !== 'local') env.DOCKER_HOST = this.host;
    return runProcess('docker', args, {
      env,
      stdin: opts.input ?? '',
      killGraceMs: KILL_GRACE_MS,
      signal: opts.signal,
      timeoutMs: opts.timeout === false ? undefined : this.commandSeconds * 1000,
      onStdout: opts.onStdout,
      onStderr: opts.onStderr,
      pauseOutput: opts.pauseOutput,
      stderrLimit: STDERR_LIMIT,
    })
      .then((r) => {
        if (r.timedOut) {
          throw new TimedOutError(
            `docker ${args.slice(0, 2).join(' ')} did not end in ${this.commandSeconds} s on runner ${this.name}: ${lastLines(r.stderr, 5)}`,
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

  async must(args: string[], opts: DockerCall = {}): Promise<DockerResult> {
    const r = await this.call(args, opts);
    if (r.exitCode !== 0) throw new Error(`docker ${args[0]} failed (exit code ${r.exitCode}): ${r.stderr.trim()}`);
    return r;
  }
}
