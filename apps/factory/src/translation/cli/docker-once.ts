import { spawn } from 'node:child_process';
import { type ProcessResult, runProcess } from '../../process';
import { AbortError } from '../../util';

interface RunOnceOptions {
  stdin: string;
  /** Added to the environment of the docker process. Values for `--env NAME` options go here, not in the arguments. */
  env: Record<string, string>;
  maxSeconds: number;
  signal?: AbortSignal;
  /** The container name: a timeout or an abort stops the container with `docker rm -f`. */
  containerName: string;
}

interface RunOnceResult {
  exitCode: number;
  stdout: string;
  stderrTail: string[];
  timedOut: boolean;
}

const STDERR_TAIL_LINES = 5;
const STDERR_MAX_CHARS = 64_000;

function removeContainer(name: string): void {
  const rm = spawn('docker', ['rm', '-f', name], { stdio: 'ignore' });
  rm.on('error', () => undefined);
}

/** A timeout gives `timedOut: true`. An abort of the caller throws. */
export async function runOnce(args: string[], o: RunOnceOptions): Promise<RunOnceResult> {
  let r: ProcessResult;
  try {
    r = await runProcess('docker', args, {
      env: { ...process.env, ...o.env },
      stdin: o.stdin,
      signal: o.signal,
      timeoutMs: o.maxSeconds * 1000,
      onStop: () => removeContainer(o.containerName),
      stderrLimit: STDERR_MAX_CHARS,
    });
  } catch (err) {
    throw err instanceof AbortError ? err : new Error(`Cannot start the docker command: ${(err as Error).message}`);
  }
  if (r.aborted) throw new AbortError();
  const lines = r.stderr.split('\n').filter((l) => l.trim());
  return {
    exitCode: r.timedOut ? -1 : r.exitCode,
    stdout: r.stdout.toString('utf8'),
    stderrTail: lines.slice(-STDERR_TAIL_LINES),
    timedOut: r.timedOut,
  };
}
