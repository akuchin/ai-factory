import {
  FINDING_SEVERITIES,
  type Emit,
  type Finding,
  type ModelTier,
  type StepRole,
  planProblems,
  RUN_OUTCOMES,
  writesSpec,
  TRIAGE_KINDS,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { execWithTimeout } from '../runner/exec-with-timeout';
import type { FileBundle } from '../runner/types';
import { AbortError } from '../util';
import { firstCredential } from './first-credential';
import { decideOutcome, type DeclaredResult } from './outcome';
import { AgentRunSession, makeLog } from './run-session';
import { shQuote } from './shell';
import { MAX_ERROR_TEXT, MAX_TEXT } from './text';
import type { PromptService } from '../prompts/service';
import type { IssueSnapshot } from '../domain/issue';
import type { TriageResult } from '../domain/pr';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  type AgentResult,
  type AgentStream,
  type RepositoryInput,
  failedResult,
  SYNC_STEP,
} from './types';

const enc = new TextEncoder();

const dec = new TextDecoder();

export interface ContainerAgentSettings {
  models: Record<ModelTier, string>;
  /** The first variable that is set is used. */
  credentialEnv: string[];
  image: string;
}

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

const SCRIPTS_DIR = new URL('../../scripts/', import.meta.url);

/** A missing file stops the start of the factory. */
function readScript(name: string): string {
  try {
    return readFileSync(new URL(name, SCRIPTS_DIR), 'utf8');
  } catch (err) {
    throw new Error(`The factory script ${name} is not in ${fileURLToPath(SCRIPTS_DIR)}.`, { cause: err });
  }
}

/** shellcheck checks the files in apps/factory/scripts/. */
const SETUP_SCRIPT = readScript('setup.sh');
const PREPARE_SCRIPT = readScript('prepare-run.sh');
const FINISH_SCRIPT = readScript('finish.sh');
const LIB_SCRIPT = readScript('lib.sh');

const EXECUTABLE_INPUTS = ['in/check.sh', 'in/prepare.sh'];

export function secretsInstallScript(paths: string[]): string {
  const lines = paths.map((p, i) => `install -D -m 600 /work/in/secrets/${i} ${shQuote(p)}`);
  return `set -eu\n${lines.join('\n')}\nrm -rf /work/in/secrets\n`;
}

/** The check of the factory must not get the secret files. */
export function secretsRemoveScript(paths: string[]): string {
  return `rm -f ${paths.map(shQuote).join(' ')}\n`;
}

function issueMarkdown(issue: IssueSnapshot): string {
  const comments = issue.comments.map((c) => `### ${c.author} at ${c.createdAt}\n\n${c.body}`).join('\n\n');
  const commentsBlock = comments ? `\n## Comments\n\n${comments}\n` : '';
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${commentsBlock}`;
}

/** The prompt goes in later as prompt.md. */
export function inputBundle(input: AgentInput, repo: RepositoryInput): FileBundle {
  const files: FileBundle = {
    'in/issue.md': enc.encode(issueMarkdown(input.issue)),
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/finish.sh': enc.encode(FINISH_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
    'in/repo.bundle': repo.bundle,
  };
  if (input.spec !== null) files['in/spec.md'] = enc.encode(input.spec);
  if (input.checkpoint) files['in/notes.md'] = input.checkpoint;
  if (input.findings.length) files['in/findings.json'] = enc.encode(JSON.stringify(input.findings, null, 2));
  if (input.comments.length) {
    const list = input.comments.map((c) => ({ id: c.id, author: c.author, block: c.blockText, comment: c.body }));
    files['in/comments.json'] = enc.encode(JSON.stringify(list, null, 2));
  }
  if (input.problem !== null) files['in/problem.md'] = enc.encode(input.problem);
  if (input.specBase)
    files['in/spec-base.txt'] = enc.encode(
      `last spec version: ${input.specBase.old}\ncurrent base: ${input.specBase.current}\n`,
    );
  if (input.instruction !== null) files['in/instruction.md'] = enc.encode(input.instruction);
  if (input.prReview) files['in/pr-review.json'] = enc.encode(JSON.stringify(input.prReview, null, 2));
  if (input.prTests?.length) files['in/pr-tests.json'] = enc.encode(JSON.stringify(input.prTests, null, 2));
  if (input.epic) files['in/epic.json'] = enc.encode(JSON.stringify(input.epic, null, 2));
  if (input.check) files['in/check.sh'] = enc.encode(input.check.script);
  if (input.prepare) {
    files['in/prepare.sh'] = enc.encode(input.prepare.script);
    files['in/prepare-run.sh'] = enc.encode(PREPARE_SCRIPT);
  }
  if (repo.with.length) {
    const lines = repo.with.map((w) =>
      [w.path, w.repo, w.defaultBranch, w.branchTip ?? '-', w.branchTip ?? w.baseSha].join('\t'),
    );
    files['in/with.tsv'] = enc.encode(`${lines.join('\n')}\n`);
    for (const w of repo.with) files[`in/with/${w.path}.bundle`] = w.bundle;
  }
  return files;
}

/**
 * The files in /work/out that the agent writes and the factory reads, for each role.
 * The prompt of the role must name each file. test/prompts.test.ts checks it,
 * and it checks that each read of a file in /work/out in the code is in this table.
 */
export const AGENT_OUTPUTS: Record<StepRole, string[]> = {
  spec: ['result.json', 'spec.md', 'questions.json', 'replies.json', 'notes.md'],
  code: ['result.json', 'problem.md', 'notes.md', 'evidence.md', 'replies.json'],
  review: ['result.json', 'findings.json'],
  qa: ['result.json', 'findings.json', 'evidence.md'],
  triage: ['result.json', 'triage.json'],
  plan: ['result.json', 'plan.md', 'plan.json', 'replies.json', 'notes.md'],
};

/**
 * The files in /work/out that a script writes, not the agent. The prompt does not name them.
 * branch.bundle: finish.sh. check.json: the check of the project, in a separate container after the run.
 */
export const SCRIPT_OUTPUTS = ['branch.bundle', 'check.json'];

/** The files in /work/in that only the scripts of the factory use. The prompt does not list them. */
const SCRIPT_INPUTS = new Set([
  'prompt.md',
  'setup.sh',
  'finish.sh',
  'repo.bundle',
  'prepare-run.sh',
  'lib.sh',
  'with.tsv',
]);

export function agentInputs(files: FileBundle): string[] {
  return Object.keys(files)
    .filter((p) => p.startsWith('in/') && !p.startsWith('in/with/'))
    .map((p) => p.slice('in/'.length))
    .filter((name) => !SCRIPT_INPUTS.has(name));
}

/** It runs as the user "agent". The container has the repository as a bundle and no GitHub token. */
export abstract class ContainerAgent implements Agent {
  abstract readonly id: string;
  protected abstract readonly label: string;
  readonly requiredRunnerType = 'docker' as const;
  readonly usesRepository = true;
  readonly usesWorkspaceInputs = true;

  constructor(
    // A function: the settings page can change the models and the image while the factory runs.
    private readonly source: ContainerAgentSettings | (() => ContainerAgentSettings),
    private readonly prompts: PromptService,
    private readonly maxStories: () => number,
    protected readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  protected get settings(): ContainerAgentSettings {
    return typeof this.source === 'function' ? this.source() : this.source;
  }

  get defaultImage(): string {
    return this.settings.image;
  }

  modelFor(tier: ModelTier): string | null {
    return this.settings.models[tier] || null;
  }

  protected firstCredential(): [name: string, value: string] {
    return firstCredential(this.settings.credentialEnv, this.env, this.label);
  }

  protected credentials(): Record<string, string> {
    return Object.fromEntries([this.firstCredential()]);
  }

  /** It runs in /work/repo and reads the prompt from stdin. */
  protected abstract command(input: AgentInput, model: string | null): string[];

  protected abstract stream(): AgentStream;

  protected async finalUsage(stream: AgentStream, _ctx: AgentContext): Promise<Usage> {
    return stream.usage();
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { runner, workspace, emit } = ctx;
    const repo = input.repository;
    if (!repo) throw new Error(`The ${this.label} agent needs the repository.`);
    const secrets = input.secrets ?? { files: [], env: {} };
    const secretPaths = secrets.files.map((f) => f.path);

    const files = await this.copyInput(input, repo, secretPaths, secrets.env, ctx);
    emit('runner', { type: 'log', level: 'info', text: `Copied the input: ${Object.keys(files).join(', ')}.` });

    const session = new AgentRunSession(ctx, repo, makeLog(emit), {
      FACTORY_GIT_NAME: repo.gitAuthor.name,
      FACTORY_GIT_EMAIL: repo.gitAuthor.email,
      FACTORY_REPO_URL: `https://github.com/${input.issue.repo}.git`,
      FACTORY_BASE: repo.defaultBranch,
      FACTORY_BRANCH: repo.branch,
      FACTORY_BRANCH_TIP: repo.branchTip ?? '',
      FACTORY_START: repo.branchTip ?? repo.baseSha,
      FACTORY_MAIN: repo.mainBranch ?? '',
    });
    await session.mustExec(
      ['sh', '/work/in/setup.sh'],
      (code) => `The repository setup failed with exit code ${code}`,
      session.gitEnv,
    );
    await this.installSecrets(session, secrets.files, secretPaths);
    const prepareFailed = await this.runPrepare(input, repo, secrets.env, ctx);
    if (prepareFailed) return prepareFailed;
    if (input.checkOnly) {
      await this.removeSecrets(session, secretPaths);
      return {
        outcome: 'succeeded',
        summary: 'The workspace is ready for the check.',
        checkpoint: null,
        outputs: {},
        findings: [],
        usage: ZERO_USAGE,
      };
    }

    const parser = this.stream();
    const agentRun = await this.runAgentProcess(input, secrets.env, parser, session);
    await this.removeSecrets(session, secretPaths);
    if (parser.result?.text)
      emit('agent', { type: 'message', role: 'assistant', text: parser.result.text.slice(0, MAX_TEXT) });
    if (input.step.role === 'code')
      await session.mustExec(
        ['sh', '/work/in/finish.sh'],
        (code) => `Cannot collect the commits: exit code ${code}`,
        session.gitEnv,
      );

    const out = await runner.copyOut(workspace, ['out']);
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });
    return this.buildResult(input, session, { out, parser, exitCode: agentRun.exitCode });
  }

  private async copyInput(
    input: AgentInput,
    repo: RepositoryInput,
    secretPaths: string[],
    secretEnv: Record<string, string>,
    ctx: AgentContext,
  ): Promise<FileBundle> {
    const { runner, workspace, emit } = ctx;
    const files = inputBundle(input, repo);
    const { text: prompt, templates } = this.prompts.render({
      role: input.step.role,
      branch: repo.branch,
      defaultBranch: repo.defaultBranch,
      round: input.round,
      inputs: agentInputs(files),
      specBase: input.specBase,
      secrets: [...secretPaths, ...Object.keys(secretEnv).map((n) => `$${n}`)],
      instructions: input.step.instructions,
      extraInstructions: input.step.extraInstructions,
      splitCheck: input.splitCheck ?? false,
      mergeBase: input.mergeBase ?? false,
      with: repo.with.map((w) => ({ repo: w.repo, path: w.path, defaultBranch: w.defaultBranch })),
    });
    emit('factory', { type: 'log', level: 'info', text: `Prompt (${templates.join(', ')}):\n${prompt}` });
    files['in/prompt.md'] = enc.encode(prompt);
    // The project scripts are executable, so their "#!" line selects the interpreter (for example bash).
    const scripts: FileBundle = {};
    for (const k of EXECUTABLE_INPUTS)
      if (files[k]) {
        scripts[k] = files[k];
        delete files[k];
      }
    await runner.copyIn(workspace, files);
    if (Object.keys(scripts).length) await runner.copyIn(workspace, scripts, 0o755);
    Object.assign(files, scripts);
    return files;
  }

  private async installSecrets(
    session: AgentRunSession,
    secretFiles: { path: string; content: Uint8Array }[],
    secretPaths: string[],
  ): Promise<void> {
    if (!secretFiles.length) return;
    const { runner, workspace, emit } = session.ctx;
    const staged: FileBundle = {};
    secretFiles.forEach((f, i) => {
      staged[`in/secrets/${i}`] = f.content;
    });
    await runner.copyIn(workspace, staged, 0o600);
    await session.mustExec(
      ['sh', '-c', secretsInstallScript(secretPaths)],
      (code) => `Cannot put the secret files in the container (exit code ${code})`,
    );
    emit('runner', { type: 'log', level: 'info', text: `Secret files: ${secretPaths.join(', ')}.` });
  }

  private async runPrepare(
    input: AgentInput,
    repo: RepositoryInput,
    secretEnv: Record<string, string>,
    ctx: AgentContext,
  ): Promise<AgentResult | null> {
    const p = input.prepare;
    if (!p) return null;
    const { runner, workspace, emit, signal } = ctx;
    emit('factory', {
      type: 'log',
      level: 'info',
      text: `Running the prepare script of the project (${p.source}, limit ${p.maxSeconds} s).`,
    });
    const { exitCode, timedOut, tail, seconds } = await execWithTimeout(
      runner,
      workspace,
      ['sh', '/work/in/prepare-run.sh'],
      {
        maxSeconds: p.maxSeconds,
        signal,
        emit,
        prefix: 'prepare',
        tailLines: 20,
        skipBlankLines: true,
        // No GitHub token and no model token. The project secrets of the step and the facts of the run.
        env: {
          ...secretEnv,
          FACTORY_BASE_SHA: repo.baseSha,
          FACTORY_BRANCH: repo.branch,
          FACTORY_ROUND: String(input.round),
          FACTORY_STEP: input.checkOnly ? SYNC_STEP : input.step.role,
        },
      },
    );
    if (timedOut || exitCode !== 0) {
      const why = timedOut ? `went above its limit of ${p.maxSeconds} s` : `failed with exit code ${exitCode}`;
      const last = tail.slice(-5).join(' | ');
      return failedResult(`The prepare script ${p.source} ${why}${last ? `: ${last}` : '.'}`, {
        summary: 'The prepare script of the project failed. The agent did not start.',
      });
    }
    emit('factory', { type: 'log', level: 'info', text: `The prepare script finished in ${seconds} s.` });
    return null;
  }

  private async runAgentProcess(
    input: AgentInput,
    secretEnv: Record<string, string>,
    parser: AgentStream,
    session: AgentRunSession,
  ): Promise<{ exitCode: number }> {
    const { runner, workspace, emit, signal } = session.ctx;
    const model = this.modelFor(input.step.model);
    const quoted = this.command(input, model).map(shQuote).join(' ');
    emit('agent', {
      type: 'message',
      role: 'system',
      text: `${this.label}, role ${input.step.role}, round ${input.round}, attempt ${input.attempt}.`,
    });
    // The prompt goes through stdin, so its size has no limit of the command line.
    const agentRun = await runner.exec(
      workspace,
      ['sh', '-c', `cd /work/repo && exec ${quoted} < /work/in/prompt.md`],
      {
        signal,
        env: { ...secretEnv, ...this.credentials() },
        onStdout: (line) => {
          for (const e of parser.push(line)) emit('agent', e);
        },
        onStderr: session.log.runnerLog('warn'),
      },
    );
    if (signal.aborted) throw new AbortError();
    return agentRun;
  }

  private async removeSecrets(session: AgentRunSession, secretPaths: string[]): Promise<void> {
    if (!secretPaths.length) return;
    await session.mustExec(
      ['sh', '-c', secretsRemoveScript(secretPaths)],
      (code) => `Cannot remove the secret files (exit code ${code})`,
    );
  }

  private async buildResult(
    input: AgentInput,
    session: AgentRunSession,
    end: { out: FileBundle; parser: AgentStream; exitCode: number },
  ): Promise<AgentResult> {
    const { out, parser, exitCode } = end;
    const { emit } = session.ctx;
    const role = input.step.role;
    const usage = await this.finalUsage(parser, session.ctx);
    const fail = (error: string) => failedResult(error, { usage, outputs: out, model: parser.model ?? undefined });

    if (!parser.result)
      return fail(`${this.label} stopped with exit code ${exitCode} and gave no result${session.log.tail()}`);
    if (parser.result.isError || exitCode !== 0) {
      return fail(
        `${this.label} returned an error (${parser.result.subtype || `exit code ${exitCode}`}): ` +
          parser.result.text.slice(0, MAX_ERROR_TEXT),
      );
    }

    const declared = readDeclared(out, emit);
    let findings: Finding[] = [];
    if (role === 'review' || role === 'qa') {
      const read = readFindings(out, role, emit);
      if (!read) return fail('The agent did not write a correct out/findings.json.');
      findings = read;
    }
    if (role === 'spec' && !out['out/spec.md']) return fail('The agent did not write out/spec.md.');
    let plan: AgentResult['plan'];
    if (role === 'plan') {
      if (!out['out/plan.md']) return fail('The agent did not write out/plan.md.');
      const parsed = parsePlan(out['out/plan.json'], this.maxStories());
      if (!parsed.ok) return fail(parsed.error);
      plan = parsed.plan;
    }
    let triage: TriageResult | undefined;
    if (role === 'triage') {
      const raw = out['out/triage.json'];
      const parsed = raw ? TriageFile.safeParse(safeJson(dec.decode(raw))) : null;
      if (!parsed?.success) return fail('The agent did not write a correct out/triage.json.');
      triage = parsed.data;
    }
    const replies =
      (writesSpec(role) && input.comments.length) || (role === 'code' && input.prReview?.comments.length)
        ? readReplies(out, emit)
        : undefined;
    const { branchBundle, withBundles, branchHasCommits } = collectBundles(out, session.repo);
    const problemFile = out['out/problem.md'];
    const decided = decideOutcome({
      role,
      declared,
      lastAnswer: parser.result.text,
      branchHasCommits,
      problemText: problemFile ? dec.decode(problemFile) : null,
      notes: out['out/notes.md'] ?? null,
    });
    return {
      ...decided,
      outputs: out,
      findings,
      usage,
      model: parser.model ?? undefined,
      branchBundle,
      withBundles,
      replies,
      ...(triage ? { triage } : {}),
      ...(plan ? { plan } : {}),
    };
  }
}

function readDeclared(out: FileBundle, emit: Emit): DeclaredResult | null {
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

function readReplies(out: FileBundle, emit: Emit): { id: number; reply: string }[] | undefined {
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

function collectBundles(out: FileBundle, repo: RepositoryInput) {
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
