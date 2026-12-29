import type { Emit } from '@ai-factory/shared';
import { AbortError } from '../util';
import type { AgentContext, RepositoryInput } from './types';

interface RunLog {
  runnerLog: (level: 'info' | 'warn') => (line: string) => void;
  tail: () => string;
}

export function makeLog(emit: Emit): RunLog {
  const stderrTail: string[] = [];
  const runnerLog = (level: 'info' | 'warn') => (line: string) => {
    if (!line.trim()) return;
    emit('runner', { type: 'log', level, text: line });
    if (level === 'warn') {
      stderrTail.push(line);
      if (stderrTail.length > 5) stderrTail.shift();
    }
  };
  return { runnerLog, tail: () => (stderrTail.length ? `: ${stderrTail.join(' | ')}` : '.') };
}

export class AgentRunSession {
  constructor(
    readonly ctx: AgentContext,
    readonly repo: RepositoryInput,
    readonly log: RunLog,
    readonly gitEnv: Record<string, string>,
  ) {}

  async exec(cmd: string[], env?: Record<string, string>): Promise<number> {
    const { runner, workspace, signal, waitForLog } = this.ctx;
    const r = await runner.exec(workspace, cmd, {
      signal,
      env,
      waitForLog,
      onStdout: this.log.runnerLog('info'),
      onStderr: this.log.runnerLog('warn'),
    });
    return r.exitCode;
  }

  async mustExec(cmd: string[], failText: (exitCode: number) => string, env?: Record<string, string>): Promise<void> {
    const exitCode = await this.exec(cmd, env);
    if (this.ctx.signal.aborted) throw new AbortError();
    if (exitCode !== 0) throw new Error(failText(exitCode) + this.log.tail());
  }
}
