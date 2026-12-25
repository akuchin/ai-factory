import {
  type Emit,
  type Finding,
  type MermaidError,
  type PipelineStep,
  PROTECTED_DIRS,
  type PrRoute,
  prRoute,
  type SpecQuestion,
  shortSha,
  TRIAGE_KINDS,
  splitBlocks,
  type EpicPlan,
  writesSpec,
} from '@ai-factory/shared';
import { parseQuestions } from '../agent/questions';
import type { AgentResult } from '../agent/types';
import type { RepoConfig } from '../config';
import { matchesPattern } from '../domain/commit-message';
import { branchOf } from '../domain/branches';
import type { TriageResult } from '../domain/pr';
import type { Task } from '../domain/task';
import { originRef, tipIfMirrored } from '../git/mirror';
import type { MirrorRepo } from '../git/git-mirror';
import { checkMermaid } from '../pipeline/mermaid';
import { errorMessage } from '../util';
import { baseOf, type CheckResult, dec, type Deps } from './deps';

const EVIDENCE_MAX = 20_000;

export interface SavedResult {
  findings: Finding[];
  specVersion: number | undefined;
  mermaidErrors: MermaidError[];
  questions: SpecQuestion[] | null;
  prRoute?: PrRoute;
}

export const keepsWork = (result: AgentResult) => result.outcome === 'succeeded' || result.outcome === 'blocked';

function protectedFinding(bad: string[]): Finding {
  return {
    source: 'factory',
    severity: 'blocking',
    title: 'The agent changed protected files',
    detail:
      `Remove the changes in these files from the branch: ${bad.join(', ')}. ` +
      `The agents must not change ${PROTECTED_DIRS.join(' or ')}.`,
  };
}

function commitFinding(bad: { sha: string; subject: string }[], pattern: string): Finding {
  const list = bad.map((c) => `${shortSha(c.sha)} "${c.subject}"`).join(', ');
  return {
    source: 'factory',
    severity: 'blocking',
    title: 'Commit messages do not match the pattern',
    detail:
      `These commits do not match the commit message pattern of the repository: ${list}. ` +
      `The pattern is: ${pattern}. Start the first line of each commit message with the task prefix.`,
  };
}

function splitBlocksSafe(markdown: string) {
  try {
    return splitBlocks(markdown);
  } catch {
    return [];
  }
}

export async function persistResult(
  deps: Deps,
  p: {
    task: Task;
    repo: RepoConfig;
    step: PipelineStep;
    runId: string;
    result: AgentResult;
    checkResult: CheckResult | null;
    baseSha: string | null;
    prReviewRound?: number | null;
    prRound?: number;
    splitCheck?: boolean;
    emit: Emit;
  },
): Promise<SavedResult> {
  const { store } = deps;
  const { task, step, result, emit } = p;
  const findings = [...result.findings];
  const imported = keepsWork(result) ? await importBranches(deps, task, p.repo, result, emit) : null;
  const added = [
    ...(imported?.protectedFiles.length ? [protectedFinding(imported.protectedFiles)] : []),
    ...(imported?.badCommits.length && task.commitMessage
      ? [commitFinding(imported.badCommits, task.commitMessage.pattern)]
      : []),
  ];
  for (const f of added) {
    findings.push(f);
    emit('factory', { type: 'finding', finding: f });
  }
  if (p.checkResult && !p.checkResult.passed) findings.push(...p.checkResult.findings);

  let saved: Omit<SavedResult, 'findings'> = { specVersion: undefined, mermaidErrors: [], questions: null };
  const specFile = result.outputs[step.role === 'plan' ? 'out/plan.md' : 'out/spec.md'];
  const oneStory = p.splitCheck && (result.plan?.stories.length ?? 0) <= 1;
  if (oneStory) emit('factory', { type: 'log', level: 'info', text: 'The plan has one story. The task stays a task.' });
  if (result.outcome === 'succeeded' && writesSpec(step.role) && specFile && !oneStory) {
    const questionsFile = result.outputs['out/questions.json'];
    saved = await saveSpecOutput(deps, {
      taskId: task.id,
      runId: p.runId,
      content: dec.decode(specFile),
      questionsText: questionsFile ? dec.decode(questionsFile) : null,
      baseSha: p.baseSha,
      replies: result.replies ?? [],
      plan: result.plan ?? null,
      repos: result.repos ?? null,
      emit,
    });
  }
  if (keepsWork(result) && step.role === 'code' && p.prReviewRound) {
    const replies = result.replies ?? [];
    await store.prs.savePrReplies(task.id, p.prReviewRound, p.runId, new Map(replies.map((r) => [r.id, r.reply])));
    emit('factory', { type: 'log', level: 'info', text: `Saved ${replies.length} replies to the PR review threads.` });
  }
  if (result.outcome === 'succeeded' && step.role === 'triage' && p.prRound && result.triage) {
    saved = { ...saved, prRoute: await saveTriage(deps, task.id, p.prRound, p.runId, result.triage, emit) };
  }
  if (result.outcome === 'blocked' && step.role === 'code') {
    await store.spec.addProblem(task.id, p.runId, result.problem ?? result.error ?? 'The agent gave no report.');
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: 'Saved the problem report. The task needs a decision about the spec.',
    });
  }
  return { findings, ...saved };
}

async function saveTriage(
  { store }: Deps,
  taskId: number,
  prRound: number,
  runId: string,
  triage: TriageResult,
  emit: Emit,
): Promise<PrRoute> {
  const input = await store.prs.prReviewInput(taskId, prRound);
  const unknown = new Set([
    ...triage.reviews.filter((x) => !input.reviews.some((r) => r.id === x.id)).map((x) => x.id),
    ...triage.threads.filter((x) => !input.comments.some((c) => c.id === x.id)).map((x) => x.id),
  ]);
  if (unknown.size) {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: `The triage file has IDs that are not in the review: ${[...unknown].join(', ')}. The factory ignores them.`,
    });
  }
  const missing = 'The triage gave no kind. The factory selected "code".';
  const reviews = input.reviews
    .filter((r) => r.body.trim())
    .map(
      (r) =>
        triage.reviews.find((x) => x.id === r.id) ?? { id: r.id, kind: 'code' as const, reason: missing, reply: null },
    );
  const threads = input.comments.map(
    (c) =>
      triage.threads.find((x) => x.id === c.id) ?? { id: c.id, kind: 'code' as const, reason: missing, reply: null },
  );
  const { override } = await store.prs.prRoundInfo(taskId, prRound);
  const failedChecks = (await store.prs.prRoundCiFailures(taskId, prRound)) !== null;
  const decided = prRoute(
    [...reviews, ...threads].map((x) => x.kind),
    override,
  );
  const route: PrRoute = failedChecks && decided === 'reply' ? 'code' : decided;
  await store.prs.saveTriage(taskId, prRound, runId, { reviews, threads }, route);
  const counts = TRIAGE_KINDS.map((k) => [k, [...reviews, ...threads].filter((x) => x.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`);
  emit('factory', {
    type: 'log',
    level: 'info',
    text:
      `Triage of PR round ${prRound}: ${counts.join(', ') || 'no remarks'}. Route: ${route}` +
      `${route !== decided ? ' (the round has failed CI checks, so the route "reply" became "code")' : ''}` +
      `${override ? ` (the reviewer set "factory: ${override}")` : ''}.`,
  });
  return route;
}

export async function taskTips({ mirror }: Deps, task: Task, repo: RepoConfig): Promise<Record<string, string>> {
  const branch = branchOf(task);
  const tips: Record<string, string> = {};
  for (const m of [repo, ...repo.with]) {
    const tip = await tipIfMirrored(mirror, m.repo, branch);
    if (tip) tips[m.repo] = tip;
  }
  return tips;
}

async function importBranches(
  { mirror, store }: Deps,
  task: Task,
  repo: RepoConfig,
  result: AgentResult,
  emit: Emit,
): Promise<{ protectedFiles: string[]; badCommits: { sha: string; subject: string }[] }> {
  const branch = branchOf(task);
  const targets: { m: MirrorRepo; prefix: string; bundle: Uint8Array | undefined; main: boolean }[] = [
    { m: repo, prefix: '', bundle: result.branchBundle, main: true },
    ...repo.with.map((w) => ({ m: w, prefix: `${w.path}/`, bundle: result.withBundles?.[w.repo], main: false })),
  ];
  const bad: string[] = [];
  let badCommits: { sha: string; subject: string }[] = [];
  for (const x of targets) {
    if (!x.bundle) continue;
    const head = await mirror.importBranch(x.m.repo, x.bundle, branch);
    if (x.main) await store.prs.setTaskBranch(task.id, branch, head);
    else await store.prs.setTaskRepoBranch(task.id, x.m.repo, branch, head);
    emit('factory', {
      type: 'log',
      level: 'info',
      text: `Took the commits of the agent: ${branch} of ${x.m.repo} is at ${shortSha(head)}.`,
    });
    const { baseBranch } = await baseOf(mirror, x.m, task);
    const changed = await mirror.changedFiles(x.m.repo, originRef(baseBranch), branch);
    bad.push(...changed.filter((f) => PROTECTED_DIRS.some((p) => f.startsWith(p))).map((f) => `${x.prefix}${f}`));
    if (x.main && task.commitMessage) {
      const { pattern } = task.commitMessage;
      const commits = await mirror.log(x.m.repo, originRef(baseBranch), branch);
      badCommits = commits.filter((c) => !matchesPattern(c.subject, pattern));
    }
  }
  return { protectedFiles: bad, badCommits };
}

async function saveSpecOutput(
  { store }: Deps,
  o: {
    taskId: number;
    runId: string;
    content: string;
    questionsText: string | null;
    baseSha: string | null;
    replies: { id: number; reply: string }[];
    plan?: EpicPlan | null;
    repos?: string[] | null;
    emit: Emit;
  },
): Promise<Omit<SavedResult, 'findings'> & { specVersion: number }> {
  const { taskId, runId, content, baseSha, replies, emit } = o;
  const parsed = parseQuestions(o.questionsText);
  const questions = parsed.ok ? parsed.questions : null;
  if (!parsed.ok) {
    emit('factory', {
      type: 'log',
      level: 'warn',
      text: `${parsed.error} The spec waits for a person, as with open questions.`,
    });
  }
  let mermaidErrors: MermaidError[] = [];
  try {
    mermaidErrors = await checkMermaid(content);
  } catch (err) {
    emit('factory', { type: 'log', level: 'warn', text: `Cannot check the Mermaid diagrams: ${errorMessage(err)}` });
  }
  const specVersion = await store.spec.saveSpec(taskId, runId, content, {
    baseSha,
    mermaidErrors,
    questions,
    plan: o.plan,
    repos: o.repos,
  });
  await store.comments.applyReplies(runId, specVersion, new Map(replies.map((r) => [r.id, r.reply])));
  for (const e of mermaidErrors) {
    const block = splitBlocksSafe(content).find((b) => b.id === e.blockId);
    await store.comments.addComment({
      taskId,
      version: specVersion,
      blockId: e.blockId,
      blockText: block?.text ?? '',
      body: `Diagram ${e.index} is not correct Mermaid. Fix the syntax.\n\n${e.message}`,
      author: 'factory',
    });
  }
  const mermaidNote = mermaidErrors.length
    ? ` ${mermaidErrors.length} Mermaid diagrams are not correct. The factory added comments.`
    : '';
  const questionsNote = questions?.length ? ` ${questions.length} open questions.` : '';
  emit('factory', {
    type: 'log',
    level: mermaidErrors.length ? 'warn' : 'info',
    text: `Saved spec v${specVersion}.${mermaidNote}${questionsNote}`,
  });
  return { specVersion, mermaidErrors, questions };
}

export function readEvidence({ redactor }: Deps, result: AgentResult, role: PipelineStep['role']): string | undefined {
  const file = role === 'code' || role === 'qa' ? result.outputs['out/evidence.md'] : undefined;
  if (!file) return undefined;
  const text = redactor.redact(dec.decode(file));
  return text.length > EVIDENCE_MAX
    ? `${text.slice(0, EVIDENCE_MAX)}\n\n(The factory cut the evidence at ${EVIDENCE_MAX} characters.)`
    : text;
}
