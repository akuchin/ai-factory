import {
  FINDING_SEVERITIES,
  type Emit,
  type Finding,
  planProblems,
  RUN_OUTCOMES,
  type StepRole,
  TRIAGE_KINDS,
  type WithSelection,
} from '@ai-factory/shared';
import { z } from 'zod';
import type { TriageResult } from '../domain/pr';
import type { FileBundle } from '../runner/types';
import type { DeclaredResult } from './outcome';
import type { AgentResult, AgentRole, RepositoryInput } from './types';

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
      repos: z.array(z.string()).optional(),
    }),
  ),
});

const wrongRepos = (names: string[], withPaths: string[]) => names.filter((n) => !withPaths.includes(n));

const unknownReposText = (names: string[], withPaths: string[]) =>
  `${names.map((n) => `"${n}"`).join(', ')} ${names.length === 1 ? 'is' : 'are'} not a path of a "with" repository. The correct paths: ${withPaths.join(', ') || '(none)'}.`;

export function parseRepos(
  raw: Uint8Array | undefined,
  withPaths: string[],
): { ok: true; repos: string[] | null } | { ok: false; error: string } {
  if (!raw) return { ok: true, repos: null };
  const parsed = z.array(z.string()).safeParse(safeJson(dec.decode(raw)));
  if (!parsed.success)
    return { ok: false, error: 'out/repos.json is not correct: use a JSON array of "path" strings.' };
  const wrong = wrongRepos(parsed.data, withPaths);
  if (wrong.length) return { ok: false, error: `out/repos.json is not correct: ${unknownReposText(wrong, withPaths)}` };
  return { ok: true, repos: [...new Set(parsed.data)] };
}

export const REPO_ASKING_ROLES: StepRole[] = ['code', 'review', 'qa', 'triage'];

export function checkNeededRepos(
  raw: Uint8Array | undefined,
  o: {
    role: AgentRole;
    withSelection: WithSelection | undefined;
    withPaths: string[];
    runPaths: string[];
  },
): { ok: true; repos: string[] } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!(REPO_ASKING_ROLES as AgentRole[]).includes(o.role))
    return fail(`The agent asked for repositories, but the role "${o.role}" cannot ask for them.`);
  if (o.withSelection !== 'spec')
    return fail('The agent asked for repositories, but the pipeline setting withSelection is not "spec".');
  if (!raw) return fail('The agent asked for repositories and did not write out/repos.json.');
  const parsed = parseRepos(raw, o.withPaths);
  if (!parsed.ok) return parsed;
  const repos = (parsed.repos ?? []).filter((p) => !o.runPaths.includes(p));
  if (!repos.length) return fail('The agent asked for repositories that are already in the run.');
  return { ok: true, repos };
}

export function parsePlan(
  raw: Uint8Array | undefined,
  maxStories: number,
  withPaths: string[] | null = null,
): { ok: true; plan: z.infer<typeof PlanFile> } | { ok: false; error: string } {
  if (!raw) return { ok: false, error: 'The agent did not write out/plan.json.' };
  const parsed = PlanFile.safeParse(safeJson(dec.decode(raw)));
  if (!parsed.success) return { ok: false, error: `out/plan.json is not correct: ${z.prettifyError(parsed.error)}` };
  const problems = planProblems(parsed.data, maxStories);
  if (problems.length) return { ok: false, error: `out/plan.json is not correct: ${problems.join(' ')}` };
  if (withPaths) {
    for (const s of parsed.data.stories) {
      const wrong = wrongRepos(s.repos ?? [], withPaths);
      if (wrong.length)
        return {
          ok: false,
          error: `out/plan.json is not correct: the story "${s.key}": ${unknownReposText(wrong, withPaths)}`,
        };
    }
  }
  return { ok: true, plan: parsed.data };
}

export type RoleRead =
  | { ok: true; findings?: Finding[]; plan?: AgentResult['plan']; triage?: TriageResult; repos?: string[] | null }
  | { ok: false; error: string };

export interface ReadContext {
  emit: Emit;
  maxStories: number;
  withPaths: string[];
  withSelection?: WithSelection;
}

interface RoleContract {
  outputs: string[];
  read(out: FileBundle, c: ReadContext): RoleRead;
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

export const ROLE_CONTRACTS: Record<AgentRole, RoleContract> = {
  onboarding: { outputs: ['result.json', 'ai-factory', 'report.json'], read: () => NOTHING },
  spec: {
    outputs: ['result.json', 'spec.md', 'questions.json', 'replies.json', 'notes.md', 'repos.json'],
    read(out, { withPaths, withSelection }) {
      if (!out['out/spec.md']) return { ok: false, error: 'The agent did not write out/spec.md.' };
      if (withSelection !== 'spec') return NOTHING;
      const parsed = parseRepos(out['out/repos.json'], withPaths);
      return parsed.ok ? { ok: true, repos: parsed.repos } : parsed;
    },
  },
  code: {
    outputs: ['result.json', 'problem.md', 'notes.md', 'evidence.md', 'replies.json', 'repos.json'],
    read: () => NOTHING,
  },
  review: findingsContract('review', ['result.json', 'findings.json', 'repos.json']),
  qa: findingsContract('qa', ['result.json', 'findings.json', 'evidence.md', 'repos.json']),
  triage: {
    outputs: ['result.json', 'triage.json', 'repos.json'],
    read(out) {
      const raw = out['out/triage.json'];
      const parsed = raw ? TriageFile.safeParse(safeJson(dec.decode(raw))) : null;
      return parsed?.success
        ? { ok: true, triage: parsed.data }
        : { ok: false, error: 'The agent did not write a correct out/triage.json.' };
    },
  },
  plan: {
    outputs: ['result.json', 'plan.md', 'plan.json', 'questions.json', 'replies.json', 'notes.md'],
    read(out, { maxStories, withPaths, withSelection }) {
      if (!out['out/plan.md']) return { ok: false, error: 'The agent did not write out/plan.md.' };
      const parsed = parsePlan(out['out/plan.json'], maxStories, withSelection === 'spec' ? withPaths : null);
      return parsed.ok ? { ok: true, plan: parsed.plan } : { ok: false, error: parsed.error };
    },
  },
};

export const AGENT_OUTPUTS = Object.fromEntries(
  Object.entries(ROLE_CONTRACTS).map(([role, c]) => [role, c.outputs]),
) as Record<AgentRole, string[]>;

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
