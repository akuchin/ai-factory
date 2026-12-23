import {
  type Emit,
  type EnvironmentCheckReport,
  type EventBody,
  type Finding,
  type ModelTier,
  type ResolvedStep,
  type RunOutcome,
  type RunState,
  type StepRole,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import type { EpicPlan, WithSelection } from '@ai-factory/shared';
import type { IssueSnapshot } from '../domain/issue';
import type { PrReviewInput, PrTestCase, TriageResult } from '../domain/pr';
import type { FileBundle, Runner, Workspace } from '../runner/types';
import type { StepMcp } from '../mcp';
import type { StepSecrets } from '../secrets';

export type AgentRole = StepRole | 'onboarding';

export type AgentStep = Omit<ResolvedStep, 'role'> & { role: AgentRole };

export interface OnboardingInput {
  proposal: { files: Record<string, string>; report: string } | null;
  feedback: { errors: string[] } | { smoke: EnvironmentCheckReport } | null;
}

export const SYNC_STEP = 'sync';
export const BASELINE_STEP = 'baseline';

export interface ShallowInfo {
  root: string;
  commits: number;
}

export interface RepositoryInput {
  bundle: Uint8Array;
  shallow?: ShallowInfo;
  defaultBranch: string;
  baseSha: string;
  branch: string;
  branchTip: string | null;
  mainBranch?: string | null;
  gitAuthor: { name: string; email: string };
  commitMessage?: { pattern: string; flags: string; prefix: string } | null;
  commitPrefix?: string | null;
  with: WithCheckoutInput[];
  missingWith?: { repo: string; path: string; description: string | null }[];
}

export interface WithCheckoutInput {
  repo: string;
  path: string;
  bundle: Uint8Array;
  shallow?: ShallowInfo;
  defaultBranch: string;
  baseSha: string;
  branchTip: string | null;
  description?: string | null;
}

export interface BaseAgentInput {
  taskId: number;
  runId: string;
  step: AgentStep;
  round: number;
  attempt: number;
  previousOutcomes: RunState[];
  issue: IssueSnapshot;
  checkpoint: Uint8Array | null;
  findings: Finding[];
  spec: string | null;
  epic?: unknown;
  ciFailures?: string | null;
  check: { script: string } | null;
  prepare: { script: string; source: string; maxSeconds: number } | null;
  secrets?: StepSecrets;
  mcp?: StepMcp;
  repository?: RepositoryInput;
  withSelection?: WithSelection;
  onboarding?: OnboardingInput;
}

export interface SpecAgentInput extends BaseAgentInput {
  comments: { id: number; blockText: string; body: string; author: string }[];
  problem: string | null;
  specBase: { old: string; current: string } | null;
  prReview?: PrReviewInput | null;
  splitCheck?: boolean;
  instruction?: string | null;
}

export interface CodeAgentInput extends BaseAgentInput {
  instruction: string | null;
  prReview?: PrReviewInput | null;
  mergeBase?: boolean;
}

export interface QaAgentInput extends BaseAgentInput {
  prTests?: PrTestCase[] | null;
}

export type AgentInput = SpecAgentInput | CodeAgentInput | QaAgentInput | BaseAgentInput;

export type RoleFieldsInput = BaseAgentInput & Partial<SpecAgentInput & CodeAgentInput & QaAgentInput>;

export const withRoleFields = (i: AgentInput): RoleFieldsInput => i as RoleFieldsInput;

export const isSpecAgentInput = (i: AgentInput): i is SpecAgentInput =>
  i.step.role === 'spec' || i.step.role === 'plan';
export const isCodeAgentInput = (i: AgentInput): i is CodeAgentInput => i.step.role === 'code';
export const isQaAgentInput = (i: AgentInput): i is QaAgentInput => i.step.role === 'qa';

export interface AgentContext {
  runner: Runner;
  workspace: Workspace;
  emit: Emit;
  signal: AbortSignal;
  reconnect?: boolean;
}

export interface AgentResult {
  outcome: RunOutcome;
  summary: string;
  checkpoint: Uint8Array | null;
  outputs: FileBundle;
  findings: Finding[];
  usage: Usage;
  model?: string;
  error?: string;
  branchBundle?: Uint8Array;
  withBundles?: Record<string, Uint8Array>;
  replies?: { id: number; reply: string }[];
  problem?: string;
  triage?: TriageResult;
  plan?: EpicPlan;
  repos?: string[] | null;
  neededRepos?: string[];
}

export function failedResult(
  error: string,
  opts: { summary?: string; usage?: Usage; outputs?: FileBundle; model?: string } = {},
): AgentResult {
  return {
    outcome: 'failed',
    summary: opts.summary ?? 'The agent run failed.',
    error,
    checkpoint: null,
    outputs: opts.outputs ?? {},
    findings: [],
    usage: opts.usage ?? ZERO_USAGE,
    model: opts.model,
  };
}

export interface Agent {
  readonly id: string;
  readonly requiredRunnerType: 'docker' | null;
  readonly usesRepository: boolean;
  readonly usesWorkspaceInputs: boolean;
  readonly needsRepository?: boolean;
  readonly defaultImage: string;
  readonly tools?: Record<string, string>;
  modelFor(tier: ModelTier): string | null;
  run(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
  prepareForCheck?(input: AgentInput, ctx: AgentContext): Promise<AgentResult>;
}

export function agentTraits(agent: Partial<Agent>): {
  requiredRunnerType: 'docker' | null;
  usesRepository: boolean;
  usesWorkspaceInputs: boolean;
} {
  const legacy = agent.needsRepository === true;
  let requiredRunnerType: 'docker' | null = legacy ? 'docker' : null;
  if (agent.requiredRunnerType !== undefined) requiredRunnerType = agent.requiredRunnerType;
  return {
    requiredRunnerType,
    usesRepository: agent.usesRepository ?? legacy,
    usesWorkspaceInputs: agent.usesWorkspaceInputs ?? legacy,
  };
}

export interface AgentStreamResult {
  isError: boolean;
  subtype: string;
  text: string;
}

export interface AgentStream {
  push(line: string): EventBody[];
  readonly result: AgentStreamResult | null;
  readonly model: string | null;
  usage(): Usage;
}
