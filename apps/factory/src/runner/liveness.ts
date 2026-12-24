import { log } from '../util';
import type { Runner, RunnerHealth } from './types';

const RUNNER_CHECK_MS = 30_000;
const RUNNER_ANSWER_MS = 20_000;

export const RUNNER_OFFLINE_SECONDS = (RUNNER_CHECK_MS * 3) / 1000;

export async function checkRunner(runner: Pick<Runner, 'health'>, stop?: AbortSignal): Promise<RunnerHealth> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), RUNNER_ANSWER_MS);
  try {
    const health = await runner.health(stop ? AbortSignal.any([limit.signal, stop]) : limit.signal);
    if (health.ok || !limit.signal.aborted) return health;
    return { ok: false, detail: `No answer from Docker in ${RUNNER_ANSWER_MS / 1000} s.` };
  } finally {
    clearTimeout(timer);
  }
}

export function watchRunners(o: {
  runners: Pick<Runner, 'name' | 'health'>[];
  isPoweredOff: (name: string) => boolean;
  touch: (names: string[]) => Promise<void>;
}): () => void {
  const stop = new AbortController();
  const failing = new Set<string>();
  const check = async (runner: Pick<Runner, 'name' | 'health'>) => {
    if (!o.isPoweredOff(runner.name)) {
      const health = await checkRunner(runner, stop.signal);
      if (stop.signal.aborted) return;
      if (!health.ok) {
        if (!failing.has(runner.name)) log('pool', `Runner ${runner.name} does not answer: ${health.detail}`);
        failing.add(runner.name);
        return;
      }
      if (failing.delete(runner.name)) log('pool', `Runner ${runner.name} answers again.`);
    }
    await o.touch([runner.name]).catch(() => undefined);
  };
  const timer = setInterval(() => {
    for (const runner of o.runners) void check(runner);
  }, RUNNER_CHECK_MS);
  return () => {
    clearInterval(timer);
    stop.abort();
  };
}
