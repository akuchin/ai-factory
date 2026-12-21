import { type Emit, type Finding, type PipelineCheck, scriptRef } from '@ai-factory/shared';
import { execWithTimeout, type ExecWithTimeoutResult } from '../runner/exec-with-timeout';
import type { Runner, Workspace } from '../runner/types';
import { type CheckResult, dec, enc } from './deps';

const CHECK_TAIL_LINES = 200;

type CheckRunOptions = {
  baseSha: string;
  branch: string;
  round: number;
  step: string;
  withPaths: string[];
  signal: AbortSignal;
  emit: Emit;
};

export function parseCheckFindings(raw: Uint8Array, emit: Emit): Finding[] {
  const findings: Finding[] = [];
  try {
    const list = JSON.parse(dec.decode(raw)) as Partial<Finding>[];
    for (const f of Array.isArray(list) ? list : []) {
      if (typeof f.title !== 'string') continue;
      findings.push({
        source: 'check',
        severity: f.severity === 'major' || f.severity === 'minor' || f.severity === 'info' ? f.severity : 'blocking',
        title: f.title,
        detail: typeof f.detail === 'string' ? f.detail : undefined,
        file: typeof f.file === 'string' ? f.file : undefined,
        line: typeof f.line === 'number' ? f.line : undefined,
      });
    }
  } catch {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: 'out/check.json is not correct JSON. The factory ignores it.',
    });
  }
  return findings;
}

function execCheck(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: CheckRunOptions,
): Promise<ExecWithTimeoutResult> {
  return execWithTimeout(
    runner,
    workspace,
    ['sh', '-c', 'rm -f /work/out/check.json; mkdir -p /work/out; cd /work/repo && exec /work/check/check.sh'],
    {
      maxSeconds: check.maxSeconds,
      signal: o.signal,
      emit: o.emit,
      prefix: 'check',
      tailLines: CHECK_TAIL_LINES,
      env: {
        FACTORY_BASE_SHA: o.baseSha,
        FACTORY_BRANCH: o.branch,
        FACTORY_ROUND: String(o.round),
        FACTORY_STEP: o.step,
        FACTORY_WITH: o.withPaths.join(' '),
      },
    },
  );
}

export type CheckRun = { exitCode: number; timedOut: boolean; seconds: number; tail: string[] };

export async function runCheck(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: CheckRunOptions,
): Promise<CheckResult> {
  const { passed, findings } = await runCheckDetailed(runner, workspace, check, o);
  return { passed, findings };
}

export async function runCheckDetailed(
  runner: Runner,
  workspace: Workspace,
  check: PipelineCheck,
  o: CheckRunOptions,
): Promise<CheckResult & { run: CheckRun }> {
  const { emit } = o;
  emit('factory', {
    type: 'log',
    level: 'info',
    text: `Running the check of the project (${scriptRef(check)}, limit ${check.maxSeconds} s).`,
  });
  // why: Executable: the "#!" line of the script selects the interpreter, for example bash.
  await runner.copyIn(
    workspace,
    { 'check/check.sh': enc.encode(check.script) },
    {
      mode: 0o755,
      signal: o.signal,
    },
  );
  const { exitCode, timedOut, tail, seconds } = await execCheck(runner, workspace, check, o);
  const run = { exitCode, timedOut, seconds, tail };
  if (exitCode === 0) {
    emit('factory', { type: 'log', level: 'info', text: `The check passed in ${seconds} s.` });
    return { passed: true, findings: [], run };
  }

  let findings: Finding[] = [];
  if (!timedOut) {
    const out = await runner
      .copyOut(workspace, ['out/check.json'], { signal: o.signal })
      .catch(() => ({}) as Record<string, Uint8Array>);
    const raw = out['out/check.json'];
    if (raw) findings = parseCheckFindings(raw, emit);
  }
  const summary: Finding = {
    source: 'check',
    severity: 'blocking',
    title: timedOut
      ? `The check went above the time limit of ${check.maxSeconds} s`
      : `The check failed with exit code ${exitCode}`,
    detail: `The last lines of the output:\n${tail.join('\n')}`,
  };
  findings.unshift(summary);
  for (const f of findings) emit('factory', { type: 'finding', finding: f });
  emit('factory', { type: 'log', level: 'warn', text: `${summary.title} after ${seconds} s.` });
  return { passed: false, findings, run };
}
