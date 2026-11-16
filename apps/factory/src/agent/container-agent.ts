import {
  DEFAULT_MODEL_TIER,
  type Emit,
  type EventBody,
  type Finding,
  type FindingSeverity,
  type ModelTier,
  type RunOutcome,
  type StepRole,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { execWithTimeout } from '../runner/exec-with-timeout';
import type { FileBundle } from '../runner/types';
import { AbortError } from '../util';
import type { PromptService } from '../prompts/service';
import type { Agent, AgentContext, AgentInput, AgentResult, IssueSnapshot, RepositoryInput } from './types';

const enc = new TextEncoder();
const dec = new TextDecoder();

/** The settings of a coding agent CLI in factory.yaml. */
export interface ContainerAgentSettings {
  /** The model of each model level. */
  models: Record<ModelTier, string>;
  /** The names of the environment variables with the credentials. The first variable that is set is used. */
  credentialEnv: string[];
  image: string;
}

/** The end of an agent run, as the agent CLI reports it. */
export interface AgentStreamResult {
  isError: boolean;
  /** A short error kind or an exit code. */
  subtype: string;
  /** The last answer of the agent, or the error message. */
  text: string;
}

/** Converts the output lines of an agent CLI to run events and keeps the state of the run. */
export interface AgentStream {
  push(line: string): EventBody[];
  readonly result: AgentStreamResult | null;
  readonly model: string | null;
  usage(): Usage;
}

const ResultFile = z.object({
  outcome: z.enum(['succeeded', 'failed', 'blocked']),
  summary: z.string().default(''),
  error: z.string().optional(),
});

const RepliesFile = z.array(z.object({ id: z.number().int(), reply: z.string() }));

const FindingsFile = z.array(
  z.object({
    severity: z.enum(['blocking', 'major', 'minor', 'info']).catch('info'),
    title: z.string(),
    detail: z.string().optional(),
    file: z.string().optional(),
    line: z.number().int().optional().catch(undefined),
  }),
);

const SCRIPTS_DIR = new URL('../../scripts/', import.meta.url);

/** Reads a fixed shell script of the factory. A missing file stops the start of the factory. */
function readScript(name: string): string {
  try {
    return readFileSync(new URL(name, SCRIPTS_DIR), 'utf8');
  } catch (err) {
    throw new Error(`The factory script ${name} is not in ${fileURLToPath(SCRIPTS_DIR)}.`, { cause: err });
  }
}

/** The scripts that run in the container. They are files in apps/factory/scripts/, checked by shellcheck. */
const SETUP_SCRIPT = readScript('setup.sh');
const PREPARE_SCRIPT = readScript('prepare-run.sh');
const FINISH_SCRIPT = readScript('finish.sh');
const LIB_SCRIPT = readScript('lib.sh');

/** The input files that the container gets as executable files: the scripts of the project. */
const EXECUTABLE_INPUTS = ['in/check.sh', 'in/prepare.sh'];

/**
 * Puts the secret files at their paths: permissions 600, owner "agent". The paths come from factory.yaml.
 * The config check permits only the characters [A-Za-z0-9._/-], so the quotes are safe.
 */
export function secretsInstallScript(paths: string[]): string {
  const lines = paths.map((p, i) => `install -D -m 600 /work/in/secrets/${i} '${p}'`);
  return `set -eu\n${lines.join('\n')}\nrm -rf /work/in/secrets\n`;
}

/** Removes the secret files after the agent. The check of the factory does not get them. */
export function secretsRemoveScript(paths: string[]): string {
  return `rm -f ${paths.map((p) => `'${p}'`).join(' ')}\n`;
}

export function issueMarkdown(issue: IssueSnapshot): string {
  const comments = issue.comments.map((c) => `### ${c.author} at ${c.createdAt}\n\n${c.body}`).join('\n\n');
  const commentsBlock = comments ? `\n## Comments\n\n${comments}\n` : '';
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${commentsBlock}`;
}

/** The files that the factory copies to /work/in before the run. The prompt goes in later as prompt.md. */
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
  spec: ['result.json', 'spec.md', 'replies.json', 'notes.md'],
  code: ['result.json', 'problem.md', 'notes.md', 'evidence.md'],
  review: ['result.json', 'findings.json'],
  qa: ['result.json', 'findings.json', 'evidence.md'],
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

/** The names of the files in /work/in that the agent reads, for example "spec.md". */
export function agentInputs(files: FileBundle): string[] {
  return Object.keys(files)
    .filter((p) => p.startsWith('in/') && !p.startsWith('in/with/'))
    .map((p) => p.slice('in/'.length))
    .filter((name) => !SCRIPT_INPUTS.has(name));
}

/**
 * A coding agent CLI in the container of the run, for example Claude Code or Copilot CLI.
 * It runs as the user "agent". The container has the repository as a bundle and no GitHub token.
 * The subclass gives the command line and the parser of the output. The file and Git flow is the same for all agents.
 */
export abstract class ContainerAgent implements Agent {
  abstract readonly id: string;
  /** The name of the agent in the log and in the errors, for example "Claude Code". */
  protected abstract readonly label: string;
  readonly needsRepository = true;
  readonly defaultImage: string;

  constructor(
    protected readonly settings: ContainerAgentSettings,
    private readonly prompts: PromptService,
    protected readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.defaultImage = settings.image;
  }

  modelFor(tier: ModelTier): string | null {
    return this.settings.models[tier] || null;
  }

  /** The credential variables that are set, by name. */
  protected credentialValues(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of this.settings.credentialEnv) {
      const v = this.env[name];
      if (v) out[name] = v;
    }
    if (Object.keys(out).length === 0) {
      throw new Error(
        `Set one of these environment variables for ${this.label}: ${this.settings.credentialEnv.join(', ')}.`,
      );
    }
    return out;
  }

  /** The environment variables with the credentials for the agent process. */
  protected credentials(): Record<string, string> {
    return this.credentialValues();
  }

  /** The command line of the agent. It runs in /work/repo and reads the prompt from stdin. */
  protected abstract command(input: AgentInput, model: string | null): string[];

  /** A new parser of the agent output for one run. */
  protected abstract stream(): AgentStream;

  /** The usage of the run after the agent stops. Default: the usage from the output. */
  protected async finalUsage(stream: AgentStream, _ctx: AgentContext): Promise<Usage> {
    return stream.usage();
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { runner, workspace, emit } = ctx;
    const repo = input.repository;
    if (!repo) throw new Error(`The ${this.label} agent needs the repository.`);
    const role = input.step.role;
    const secrets = input.secrets ?? { files: [], env: {} };
    const secretPaths = secrets.files.map((f) => f.path);

    const files = await this.copyInput(input, repo, secretPaths, secrets.env, ctx);
    emit('runner', { type: 'log', level: 'info', text: `Copied the input: ${Object.keys(files).join(', ')}.` });

    const log = this.makeLog(emit);
    const gitEnv = {
      FACTORY_GIT_NAME: repo.gitAuthor.name,
      FACTORY_GIT_EMAIL: repo.gitAuthor.email,
      FACTORY_REPO_URL: `https://github.com/${input.issue.repo}.git`,
      FACTORY_BASE: repo.defaultBranch,
      FACTORY_BRANCH: repo.branch,
      FACTORY_BRANCH_TIP: repo.branchTip ?? '',
      FACTORY_START: repo.branchTip ?? repo.baseSha,
    };
    await this.runSetup(ctx, gitEnv, log);
    await this.installSecrets(ctx, secrets.files, secretPaths, log);
    const prepareFailed = await this.runPrepare(input, repo, secrets.env, ctx);
    if (prepareFailed) return prepareFailed;

    const parser = this.stream();
    const agentRun = await this.runAgentProcess(input, secrets.env, parser, ctx, log);
    await this.removeSecrets(ctx, secretPaths, log);
    if (parser.result?.text)
      emit('agent', { type: 'message', role: 'assistant', text: parser.result.text.slice(0, 4000) });
    if (role === 'code') await this.runFinish(ctx, gitEnv, log);

    const out = await runner.copyOut(workspace, ['out']);
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });
    return this.buildResult(input, repo, out, parser, agentRun.exitCode, ctx, log);
  }

  /** Renders the prompt and copies the input files into the container. Returns the copied files. */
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

  /** The log of the runner output. It keeps the last 5 lines of stderr for the error texts. */
  private makeLog(emit: Emit): RunLog {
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

  private async runSetup(ctx: AgentContext, gitEnv: Record<string, string>, log: RunLog): Promise<void> {
    const { runner, workspace, signal } = ctx;
    const setup = await runner.exec(workspace, ['sh', '/work/in/setup.sh'], {
      signal,
      env: gitEnv,
      onStdout: log.runnerLog('info'),
      onStderr: log.runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
    if (setup.exitCode !== 0)
      throw new Error(`The repository setup failed with exit code ${setup.exitCode}${log.tail()}`);
  }

  private async installSecrets(
    ctx: AgentContext,
    secretFiles: { path: string; content: Uint8Array }[],
    secretPaths: string[],
    log: RunLog,
  ): Promise<void> {
    if (!secretFiles.length) return;
    const { runner, workspace, emit, signal } = ctx;
    const staged: FileBundle = {};
    secretFiles.forEach((f, i) => {
      staged[`in/secrets/${i}`] = f.content;
    });
    await runner.copyIn(workspace, staged, 0o600);
    const r = await runner.exec(workspace, ['sh', '-c', secretsInstallScript(secretPaths)], {
      signal,
      onStdout: log.runnerLog('info'),
      onStderr: log.runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
    if (r.exitCode !== 0)
      throw new Error(`Cannot put the secret files in the container (exit code ${r.exitCode})${log.tail()}`);
    emit('runner', { type: 'log', level: 'info', text: `Secret files: ${secretPaths.join(', ')}.` });
  }

  /** Runs the prepare script of the project. Returns a failed result when it fails, else null. */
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
          FACTORY_STEP: input.step.role,
        },
      },
    );
    if (timedOut || exitCode !== 0) {
      const why = timedOut ? `went above its limit of ${p.maxSeconds} s` : `failed with exit code ${exitCode}`;
      const last = tail.slice(-5).join(' | ');
      return {
        outcome: 'failed',
        summary: 'The prepare script of the project failed. The agent did not start.',
        error: `The prepare script ${p.source} ${why}${last ? `: ${last}` : '.'}`,
        checkpoint: null,
        outputs: {},
        findings: [],
        usage: ZERO_USAGE,
      };
    }
    emit('factory', { type: 'log', level: 'info', text: `The prepare script finished in ${seconds} s.` });
    return null;
  }

  private async runAgentProcess(
    input: AgentInput,
    secretEnv: Record<string, string>,
    parser: AgentStream,
    ctx: AgentContext,
    log: RunLog,
  ): Promise<{ exitCode: number }> {
    const { runner, workspace, emit, signal } = ctx;
    const model = this.modelFor(input.step.model ?? DEFAULT_MODEL_TIER);
    const quoted = this.command(input, model)
      .map((a) => `'${a.replace(/'/g, `'\\''`)}'`)
      .join(' ');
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
        onStderr: log.runnerLog('warn'),
      },
    );
    if (signal.aborted) throw new AbortError();
    return agentRun;
  }

  private async removeSecrets(ctx: AgentContext, secretPaths: string[], log: RunLog): Promise<void> {
    if (!secretPaths.length) return;
    const { runner, workspace, signal } = ctx;
    const r = await runner.exec(workspace, ['sh', '-c', secretsRemoveScript(secretPaths)], {
      signal,
      onStderr: log.runnerLog('warn'),
    });
    if (r.exitCode !== 0) throw new Error(`Cannot remove the secret files (exit code ${r.exitCode})${log.tail()}`);
  }

  /** The code role: collects the commits of the agent. */
  private async runFinish(ctx: AgentContext, gitEnv: Record<string, string>, log: RunLog): Promise<void> {
    const { runner, workspace, signal } = ctx;
    const finish = await runner.exec(workspace, ['sh', '/work/in/finish.sh'], {
      signal,
      env: gitEnv,
      onStdout: log.runnerLog('info'),
      onStderr: log.runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
    if (finish.exitCode !== 0) throw new Error(`Cannot collect the commits: exit code ${finish.exitCode}${log.tail()}`);
  }

  /** Reads the output files of the agent and builds the result. */
  private async buildResult(
    input: AgentInput,
    repo: RepositoryInput,
    out: FileBundle,
    parser: AgentStream,
    agentExitCode: number,
    ctx: AgentContext,
    log: RunLog,
  ): Promise<AgentResult> {
    const { emit } = ctx;
    const role = input.step.role;
    const usage = await this.finalUsage(parser, ctx);
    const fail = (error: string, summary = 'The agent run failed.'): AgentResult => ({
      outcome: 'failed',
      summary,
      error,
      checkpoint: null,
      outputs: out,
      findings: [],
      usage,
      model: parser.model ?? undefined,
    });

    if (!parser.result)
      return fail(`${this.label} stopped with exit code ${agentExitCode} and gave no result${log.tail()}`);
    if (parser.result.isError || agentExitCode !== 0) {
      return fail(
        `${this.label} returned an error (${parser.result.subtype || `exit code ${agentExitCode}`}): ` +
          parser.result.text.slice(0, 500),
      );
    }

    let declared: z.infer<typeof ResultFile> | null = null;
    const resultFile = out['out/result.json'];
    if (resultFile) {
      const parsed = ResultFile.safeParse(safeJson(dec.decode(resultFile)));
      if (parsed.success) declared = parsed.data;
      else
        emit('factory', {
          type: 'log',
          level: 'warn',
          text: 'out/result.json is not correct. The factory ignores it.',
        });
    }

    let findings: Finding[] = [];
    if (role === 'review' || role === 'qa') {
      const raw = out['out/findings.json'];
      const parsed = raw ? FindingsFile.safeParse(safeJson(dec.decode(raw))) : null;
      if (!parsed?.success) return fail('The agent did not write a correct out/findings.json.');
      findings = parsed.data.map((f) => ({ ...f, source: role, severity: f.severity as FindingSeverity }));
      for (const f of findings) emit('agent', { type: 'finding', finding: f });
    }
    if (role === 'spec' && !out['out/spec.md']) return fail('The agent did not write out/spec.md.');
    let replies: { id: number; reply: string }[] | undefined;
    if (role === 'spec' && input.comments.length) {
      const raw = out['out/replies.json'];
      const parsed = raw ? RepliesFile.safeParse(safeJson(dec.decode(raw))) : null;
      if (parsed?.success) replies = parsed.data;
      else
        emit('factory', {
          type: 'log',
          level: 'warn',
          text: 'out/replies.json is missing or not correct. The comments get no reply.',
        });
    }
    const problemFile = out['out/problem.md'];

    const branchBundle = out['out/branch.bundle'];
    const withBundles: Record<string, Uint8Array> = {};
    for (const w of repo.with) {
      const b = out[`out/with/${w.path}.bundle`];
      if (b) withBundles[w.repo] = b;
    }
    const hasWork =
      !!branchBundle || !!repo.branchTip || Object.keys(withBundles).length > 0 || repo.with.some((w) => w.branchTip);
    let outcome: RunOutcome = declared?.outcome ?? 'succeeded';
    let error = declared?.error;
    if (role === 'code' && outcome === 'succeeded' && !hasWork) {
      outcome = 'failed';
      error = 'The agent made no commits.';
    }
    const keepsNotes = role === 'spec' || role === 'code';
    return {
      outcome,
      summary: declared?.summary || parser.result.text.slice(0, 300) || `${role} finished.`,
      error: outcome === 'succeeded' ? undefined : (error ?? declared?.summary ?? 'The agent did not finish the work.'),
      checkpoint:
        keepsNotes && (outcome === 'succeeded' || outcome === 'blocked') ? (out['out/notes.md'] ?? null) : null,
      outputs: out,
      findings,
      usage,
      model: parser.model ?? undefined,
      branchBundle,
      withBundles,
      replies,
      problem:
        outcome === 'blocked'
          ? problemFile
            ? dec.decode(problemFile)
            : (error ?? declared?.summary ?? 'The agent gave no report.')
          : undefined,
    };
  }
}

interface RunLog {
  runnerLog: (level: 'info' | 'warn') => (line: string) => void;
  tail: () => string;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
