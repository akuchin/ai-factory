import { type PipelineCheck, scriptRef } from '@ai-factory/shared';
import type { FileBundle } from '../files/bundle';
import { execWithTimeout } from '../runner/exec-with-timeout';
import type { StepSecrets } from '../secrets';
import { EXECUTABLE_INPUTS } from './inputs';
import type { AgentContext, RepositoryInput } from './types';

export function workspaceEnv(issueRepo: string, repo: RepositoryInput): Record<string, string> {
  return {
    FACTORY_GIT_NAME: repo.gitAuthor.name,
    FACTORY_GIT_EMAIL: repo.gitAuthor.email,
    FACTORY_REPO_URL: `https://github.com/${issueRepo}.git`,
    FACTORY_BASE: repo.defaultBranch,
    FACTORY_BRANCH: repo.branch,
    FACTORY_BRANCH_TIP: repo.branchTip ?? '',
    FACTORY_START: repo.branchTip ?? repo.baseSha,
    FACTORY_MAIN: repo.mainBranch ?? '',
  };
}

export interface ScriptRun {
  baseSha: string;
  branch: string;
  round: number;
  step: string;
  withPaths: string[];
}

export function scriptEnv(o: ScriptRun): Record<string, string> {
  return {
    FACTORY_BASE_SHA: o.baseSha,
    FACTORY_BRANCH: o.branch,
    FACTORY_ROUND: String(o.round),
    FACTORY_STEP: o.step,
    FACTORY_WITH: o.withPaths.join(' '),
  };
}

export async function copyInputs({ runner, workspace, signal }: AgentContext, files: FileBundle): Promise<string[]> {
  const pick = (executable: boolean): FileBundle =>
    Object.fromEntries(Object.entries(files).filter(([k]) => EXECUTABLE_INPUTS.includes(k) === executable));
  const plain = pick(false);
  // why: The project scripts are executable, so their "#!" line selects the interpreter (for example bash).
  const scripts = pick(true);
  await runner.copyIn(workspace, plain, { signal });
  if (Object.keys(scripts).length) await runner.copyIn(workspace, scripts, { mode: 0o755, signal });
  return [...Object.keys(plain), ...Object.keys(scripts)];
}

export async function copySecrets(
  { runner, workspace, signal }: AgentContext,
  files: StepSecrets['files'],
): Promise<void> {
  const staged = Object.fromEntries(files.map((f, i) => [`in/secrets/${i}`, f.content]));
  await runner.copyIn(workspace, staged, { mode: 0o600, signal });
}

export async function runPrepareScript(
  { runner, workspace, emit, signal, waitForLog }: AgentContext,
  prepare: Pick<PipelineCheck, 'source' | 'sha' | 'maxSeconds'>,
  env: Record<string, string>,
) {
  const run = await execWithTimeout(runner, workspace, ['sh', '/work/in/prepare-run.sh'], {
    maxSeconds: prepare.maxSeconds,
    signal,
    waitForLog,
    emit,
    prefix: 'prepare',
    tailLines: 50,
    skipBlankLines: true,
    env,
  });
  let why: string | null = null;
  if (run.timedOut) why = `went above its limit of ${prepare.maxSeconds} s`;
  else if (run.exitCode !== 0) why = `failed with exit code ${run.exitCode}`;
  return { ...run, failure: why && `The prepare script ${scriptRef(prepare)} ${why}` };
}
