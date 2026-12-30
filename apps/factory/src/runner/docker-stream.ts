import { loadScript } from '../scripts';
import { AbortError, abortableSleep } from '../util';
import { type DockerCli, stdoutText } from './docker-cli';
import { type FollowOptions, RUN_DIR, type Workspace } from './types';

const FOLLOW_IDLE_LIMIT = 10;
const FOLLOW_STREAM_SCRIPT = loadScript('follow-stream.sh', { RUN_DIR });
const READ_STREAM_SCRIPT = loadScript('read-stream.sh', { RUN_DIR });

async function tailLines(
  cli: DockerCli,
  ws: Workspace,
  from: number,
  follow: boolean,
  o: FollowOptions,
): Promise<number> {
  let next = from;
  const script = follow ? FOLLOW_STREAM_SCRIPT : READ_STREAM_SCRIPT;
  await cli.call(['exec', ws.id, 'sh', '-c', script, 'sh', String(from)], {
    signal: o.signal,
    timeout: false,
    pauseOutput: o.waitForLog,
    onStdout: (line) => o.onStdout(line, next++),
    onStderr: () => undefined,
  });
  return next;
}

export async function followStream(cli: DockerCli, ws: Workspace, opts: FollowOptions): Promise<{ exitCode: number }> {
  let next = opts.fromLine;
  let idle = 0;
  for (;;) {
    if (opts.signal.aborted) throw new AbortError();
    const before = next;
    next = await tailLines(cli, ws, next, true, { ...opts, fromLine: next });
    next = await tailLines(cli, ws, next, false, { ...opts, fromLine: next });
    const exit = await cli.call(['exec', ws.id, 'cat', `${RUN_DIR}/exit`], { signal: opts.signal });
    if (exit.exitCode === 0) return { exitCode: Number(stdoutText(exit).trim()) };
    idle = next === before ? idle + 1 : 0;
    if (idle >= FOLLOW_IDLE_LIMIT)
      throw new Error(`The agent process of ${ws.id} gave no exit code and no output: ${exit.stderr.trim()}`);
    await abortableSleep(1000, opts.signal);
  }
}
