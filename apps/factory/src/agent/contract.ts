import {
  FINDING_SEVERITIES,
  type Emit,
  type Finding,
  planProblems,
  RUN_OUTCOMES,
  type StepRole,
  TRIAGE_KINDS,
} from '@ai-factory/shared';
import { z } from 'zod';
import type { TriageResult } from '../domain/pr';
import type { FileBundle } from '../runner/types';
import type { DeclaredResult } from './outcome';
import type { AgentResult, RepositoryInput } from './types';

const dec = new TextDecoder();

const DECLARED_OUTCOMES = RUN_OUTCOMES.filter((o): o is DeclaredResult['outcome'] => o !== 'cancelled');

const ResultFile = z.object({
  outcome: z.enum(DECLARED_OUTCOMES as [DeclaredResult['outcome'], ...DeclaredResult['outcome'][]]),
  summary: z.string().default(''),
  error: z.string().optional(),
});

const RepliesFile = z.array(z.object({ id: z.number().int(), reply: z.string() }));

export const FindingsFile = z.array(
  z.object({
    severity: z.enum(FINDING_SEVERITIES).catch('info'),
    title: z.string(),
    detail: z.string().optional(),
    file: z.string().optional(),
    line: z.number().int().optional().catch(undefined),
  }),
);

/** A kind that is not known becomes "code": a fix round is the route of the PR rounds before the triage. */
const TriageKindField = z.enum(TRIAGE_KINDS).catch('code');
export const TriageFile = z.object({
  reviews: z
    .array(
      z.object({
        id: z.number().int(),
        kind: TriageKindField,
        reason: z.string().default(''),
        reply: z
          .string()
          .nullish()
          .transform((r) => r?.trim() || null),
      }),
    )
    .default([]),
  threads: z
    .array(
      z.object({
        id: z.number().int(),
        kind: TriageKindField,
        reason: z.string().default(''),
        reply: z
          .string()
          .nullish()
          .transform((r) => r?.trim() || null),
      }),
    )
    .default([]),
});

const PlanFile = z.object({
  stories: z.array(
    z.object({
      key: z.string(),
      title: z.string().min(1),
      body: z.string().default(''),
      acceptance: z.array(z.string()).default([]),
      dependsOn: z.array(z.string()).default([]),
      areas: z.array(z.string()).default([]),
    }),
  ),
});

/** The error text tells the agent of the next run what to fix, so it lists each problem. */
export function parsePlan(
  raw: Uint8Array | undefined,
  maxStories: number,
): { ok: true; plan: z.infer<typeof PlanFile> } | { ok: false; error: string } {
  if (!raw) return { ok: false, error: 'The agent did not write out/plan.json.' };
  const parsed = PlanFile.safeParse(safeJson(dec.decode(raw)));
  if (!parsed.success) return { ok: false, error: `out/plan.json is not correct: ${z.prettifyError(parsed.error)}` };
  const problems = planProblems(parsed.data, maxStories);
  if (problems.length) return { ok: false, error: `out/plan.json is not correct: ${problems.join(' ')}` };
  return { ok: true, plan: parsed.data };
}

type RoleRead =
  | { ok: true; findings?: Finding[]; plan?: AgentResult['plan']; triage?: TriageResult }
  | { ok: false; error: string };

interface RoleContract {
  outputs: string[];
  read(out: FileBundle, c: { emit: Emit; maxStories: number }): RoleRead;
}

const NOTHING: RoleRead = { ok: true };

function findingsContract(role: StepRole, outputs: string[]): RoleContract {
  return {
    outputs,
    read(out, { emit }) {
      const findings = readFindings(out, role, emit);
      return findings
        ? { ok: true, findings }
        : { ok: false, error: 'The agent did not write a correct out/findings.json.' };
    },
  };
}

/**
 * The files in /work/out that the agent writes and the factory reads, for each role.
 * The prompt of the role must name each file. test/prompts.test.ts checks it,
 * and it checks that each read of a file in /work/out in the code is in this table.
 */
export const ROLE_CONTRACTS: Record<StepRole, RoleContract> = {
  spec: {
    outputs: ['result.json', 'spec.md', 'questions.json', 'replies.json', 'notes.md'],
    read: (out) => (out['out/spec.md'] ? NOTHING : { ok: false, error: 'The agent did not write out/spec.md.' }),
  },
  code: { outputs: ['result.json', 'problem.md', 'notes.md', 'evidence.md', 'replies.json'], read: () => NOTHING },
  review: findingsContract('review', ['result.json', 'findings.json']),
  qa: findingsContract('qa', ['result.json', 'findings.json', 'evidence.md']),
  triage: {
    outputs: ['result.json', 'triage.json'],
    read(out) {
      const raw = out['out/triage.json'];
      const parsed = raw ? TriageFile.safeParse(safeJson(dec.decode(raw))) : null;
      return parsed?.success
        ? { ok: true, triage: parsed.data }
        : { ok: false, error: 'The agent did not write a correct out/triage.json.' };
    },
  },
  plan: {
    outputs: ['result.json', 'plan.md', 'plan.json', 'replies.json', 'notes.md'],
    read(out, { maxStories }) {
      if (!out['out/plan.md']) return { ok: false, error: 'The agent did not write out/plan.md.' };
      const parsed = parsePlan(out['out/plan.json'], maxStories);
      return parsed.ok ? { ok: true, plan: parsed.plan } : { ok: false, error: parsed.error };
    },
  },
};

export const AGENT_OUTPUTS = Object.fromEntries(
  Object.entries(ROLE_CONTRACTS).map(([role, c]) => [role, c.outputs]),
) as Record<StepRole, string[]>;

/**
 * The files in /work/out that a script writes, not the agent. The prompt does not name them.
 * branch.bundle: finish.sh. check.json: the check of the project, in a separate container after the run.
 */
export const SCRIPT_OUTPUTS = ['branch.bundle', 'check.json'];

export function readDeclared(out: FileBundle, emit: Emit): DeclaredResult | null {
  const raw = out['out/result.json'];
  if (!raw) return null;
  const parsed = ResultFile.safeParse(safeJson(dec.decode(raw)));
  if (parsed.success) return parsed.data;
  emit('factory', { type: 'log', level: 'warn', text: 'out/result.json is not correct. The factory ignores it.' });
  return null;
}

function readFindings(out: FileBundle, role: StepRole, emit: Emit): Finding[] | null {
  const raw = out['out/findings.json'];
  const parsed = raw ? FindingsFile.safeParse(safeJson(dec.decode(raw))) : null;
  if (!parsed?.success) return null;
  const findings = parsed.data.map((f) => ({ ...f, source: role }));
  for (const f of findings) emit('agent', { type: 'finding', finding: f });
  return findings;
}

export function readReplies(out: FileBundle, emit: Emit): { id: number; reply: string }[] | undefined {
  const raw = out['out/replies.json'];
  const parsed = raw ? RepliesFile.safeParse(safeJson(dec.decode(raw))) : null;
  if (parsed?.success) return parsed.data;
  emit('factory', {
    type: 'log',
    level: 'warn',
    text: 'out/replies.json is missing or not correct. The comments get no reply from the agent.',
  });
  return undefined;
}

export function collectBundles(out: FileBundle, repo: RepositoryInput) {
  const branchBundle = out['out/branch.bundle'];
  const withBundles: Record<string, Uint8Array> = {};
  for (const w of repo.with) {
    const b = out[`out/with/${w.path}.bundle`];
    if (b) withBundles[w.repo] = b;
  }
  // True if this run made new commits, or if the task branch of a repository had commits before the run.
  // So a code run with no new commits still succeeds when the branch existed before.
  const branchHasCommits =
    !!branchBundle || !!repo.branchTip || Object.keys(withBundles).length > 0 || repo.with.some((w) => w.branchTip);
  return { branchBundle, withBundles, branchHasCommits };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
