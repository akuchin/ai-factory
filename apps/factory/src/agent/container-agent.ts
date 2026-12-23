import { type ModelTier, type Usage, ZERO_USAGE } from '@ai-factory/shared';
import { execWithTimeout } from '../runner/exec-with-timeout';
import type { FileBundle } from '../runner/types';
import { AbortError } from '../util';
import {
  collectBundles,
  readDeclared,
  readReplies,
  REPO_ASKING_ROLES,
  type RoleRead,
  ROLE_CONTRACTS,
} from './contract';
import { type CredentialItem, firstCredential } from './first-credential';
import type { AgentType } from '../config';
import {
  agentInputs,
  EXECUTABLE_INPUTS,
  inputBundle,
  installSecretsCommand,
  removeSecretsCommand,
  startAgentCommand,
} from './inputs';
import { decideOutcome } from './outcome';
import { AgentRunSession, makeLog } from './run-session';
import { MAX_ERROR_TEXT, MAX_TEXT } from './text';
import type { PromptService } from '../prompts/service';
import { scriptRef, shortSha, writesSpec } from '@ai-factory/shared';
import type { Finding } from '@ai-factory/shared';
import {
  type Agent,
  type AgentContext,
  type AgentInput,
  withRoleFields,
  type AgentResult,
  type AgentStream,
  type RepositoryInput,
  failedResult,
  SYNC_STEP,
} from './types';

const enc = new TextEncoder();

export interface ContainerAgentSettings {
  models: Record<ModelTier, string>;
  credentialEnv: CredentialItem[];
  image: string;
  tools?: Record<string, string>;
}

function shallowRootOf(repo: RepositoryInput): string {
  const shallow = repo.shallow ?? repo.with.find((w) => w.shallow)?.shallow;
  return shallow ? shortSha(shallow.root) : '';
}

export abstract class ContainerAgent implements Agent {
  abstract readonly type: AgentType;
  protected abstract readonly label: string;
  protected readonly defaultCredentialAs: string | undefined = undefined;
  readonly requiredRunnerType = 'docker' as const;
  readonly usesRepository = true;
  readonly usesWorkspaceInputs = true;

  constructor(
    private readonly source: ContainerAgentSettings | (() => ContainerAgentSettings),
    private readonly prompts: PromptService,
    private readonly maxStories: () => number,
    protected readonly env: NodeJS.ProcessEnv = process.env,
    private readonly name?: string,
  ) {}

  get id(): string {
    return this.name ?? this.type;
  }

  protected get settings(): ContainerAgentSettings {
    return typeof this.source === 'function' ? this.source() : this.source;
  }

  get defaultImage(): string {
    return this.settings.image;
  }

  get tools(): Record<string, string> {
    return this.settings.tools ?? {};
  }

  modelFor(tier: ModelTier): string | null {
    return this.settings.models[tier] || null;
  }

  protected firstCredential(): [name: string, value: string] {
    return firstCredential(this.settings.credentialEnv, this.env, this.id, this.defaultCredentialAs);
  }

  protected credentials(): Record<string, string> {
    return Object.fromEntries([this.firstCredential()]);
  }

  protected mcpConfig(_input: AgentInput): Record<string, Uint8Array> {
    return {};
  }

  protected abstract command(input: AgentInput, model: string | null): string[];

  protected abstract stream(): AgentStream;

  protected async finalUsage(stream: AgentStream, _ctx: AgentContext): Promise<Usage> {
    return stream.usage();
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { runner, workspace, emit } = ctx;
    const prepared = ctx.reconnect
      ? this.reconnectSession(input, ctx)
      : await this.prepareWorkspace(input, ctx, input.step.role);
    if ('failed' in prepared) return prepared.failed;
    const { session, secretPaths, secretEnv } = prepared;

    const parser = this.stream();
    const agentRun = await this.runAgentProcess(input, secretEnv, parser, session, !!ctx.reconnect);
    await this.removeSecrets(session, secretPaths);
    if (parser.result?.text)
      emit('agent', { type: 'message', role: 'assistant', text: parser.result.text.slice(0, MAX_TEXT) });
    if (input.step.role === 'code')
      await session.mustExec(
        ['sh', '/work/in/finish.sh'],
        (code) => `Cannot collect the commits: exit code ${code}`,
        session.gitEnv,
      );

    const out = await runner.copyOut(workspace, ['out'], { signal: ctx.signal });
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });
    return this.buildResult(input, session, { out, parser, exitCode: agentRun.exitCode });
  }

  async prepareForCheck(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const prepared = await this.prepareWorkspace(input, ctx, SYNC_STEP);
    if ('failed' in prepared) return prepared.failed;
    await this.removeSecrets(prepared.session, prepared.secretPaths);
    return {
      outcome: 'succeeded',
      summary: 'The workspace is ready for the check.',
      checkpoint: null,
      outputs: {},
      findings: [],
      usage: ZERO_USAGE,
    };
  }

  private reconnectSession(
    input: AgentInput,
    ctx: AgentContext,
  ): { session: AgentRunSession; secretPaths: string[]; secretEnv: Record<string, string> } {
    const repo = input.repository;
    if (!repo) throw new Error(`The ${this.label} agent needs the repository.`);
    const secrets = input.secrets ?? { files: [], env: {} };
    const session = new AgentRunSession(ctx, repo, makeLog(ctx.emit), {
      FACTORY_GIT_NAME: repo.gitAuthor.name,
      FACTORY_GIT_EMAIL: repo.gitAuthor.email,
      FACTORY_REPO_URL: `https://github.com/${input.issue.repo}.git`,
      FACTORY_BASE: repo.defaultBranch,
      FACTORY_BRANCH: repo.branch,
      FACTORY_BRANCH_TIP: repo.branchTip ?? '',
      FACTORY_START: repo.branchTip ?? repo.baseSha,
      FACTORY_MAIN: repo.mainBranch ?? '',
    });
    return { session, secretPaths: secrets.files.map((f) => f.path), secretEnv: secrets.env };
  }

  private async prepareWorkspace(
    input: AgentInput,
    ctx: AgentContext,
    stepName: string,
  ): Promise<
    { session: AgentRunSession; secretPaths: string[]; secretEnv: Record<string, string> } | { failed: AgentResult }
  > {
    const { emit } = ctx;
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
    const mcpFiles = this.mcpConfig(input);
    if (Object.keys(mcpFiles).length)
      await ctx.runner.copyIn(ctx.workspace, mcpFiles, { mode: 0o600, signal: ctx.signal });
    await session.mustExec(
      ['sh', '/work/in/setup.sh'],
      (code) => `The repository setup failed with exit code ${code}`,
      session.gitEnv,
    );
    await this.installSecrets(session, secrets.files, secretPaths);
    const failed = await this.runPrepare(input, repo, secrets.env, ctx, stepName);
    if (failed) return { failed };
    return { session, secretPaths, secretEnv: secrets.env };
  }

  private async copyInput(
    input: AgentInput,
    repo: RepositoryInput,
    secretPaths: string[],
    secretEnv: Record<string, string>,
    ctx: AgentContext,
  ): Promise<FileBundle> {
    const { runner, workspace, emit, signal } = ctx;
    const files = inputBundle(input, repo);
    const { text: prompt, templates } = this.prompts.render({
      role: input.step.role,
      branch: repo.branch,
      defaultBranch: repo.defaultBranch,
      round: input.round,
      inputs: agentInputs(files),
      specBase: withRoleFields(input).specBase ?? null,
      secrets: [...secretPaths, ...Object.keys(secretEnv).map((n) => `$${n}`)],
      mcp: (input.mcp?.servers ?? []).map((s) => ({ name: s.name, tools: s.tools })),
      instructions: input.step.instructions,
      extraInstructions: input.step.extraInstructions,
      splitCheck: withRoleFields(input).splitCheck ?? false,
      mergeBase: withRoleFields(input).mergeBase ?? false,
      commitPrefix: repo.commitPrefix ?? '',
      shallowRoot: shallowRootOf(repo),
      selectsRepos: input.withSelection === 'spec' && writesSpec(input.step.role),
      asksRepos:
        input.withSelection === 'spec' &&
        (REPO_ASKING_ROLES as string[]).includes(input.step.role) &&
        (repo.missingWith ?? []).length > 0,
      missingWith: (repo.missingWith ?? []).map((w) => ({ ...w })),
      with: repo.with.map((w) => ({
        repo: w.repo,
        path: w.path,
        defaultBranch: w.defaultBranch,
        description: w.description ?? null,
      })),
    });
    emit('factory', { type: 'log', level: 'info', text: `Prompt (${templates.join(', ')}):\n${prompt}` });
    files['in/prompt.md'] = enc.encode(prompt);
    // why: The project scripts are executable, so their "#!" line selects the interpreter (for example bash).
    const scripts: FileBundle = {};
    for (const k of EXECUTABLE_INPUTS)
      if (files[k]) {
        scripts[k] = files[k];
        delete files[k];
      }
    await runner.copyIn(workspace, files, { signal });
    if (Object.keys(scripts).length) await runner.copyIn(workspace, scripts, { mode: 0o755, signal });
    Object.assign(files, scripts);
    return files;
  }

  private async installSecrets(
    session: AgentRunSession,
    secretFiles: { path: string; content: Uint8Array }[],
    secretPaths: string[],
  ): Promise<void> {
    if (!secretFiles.length) return;
    const { runner, workspace, emit, signal } = session.ctx;
    const staged: FileBundle = {};
    secretFiles.forEach((f, i) => {
      staged[`in/secrets/${i}`] = f.content;
    });
    await runner.copyIn(workspace, staged, { mode: 0o600, signal });
    await session.mustExec(
      installSecretsCommand(secretPaths),
      (code) => `Cannot put the secret files in the container (exit code ${code})`,
    );
    emit('runner', { type: 'log', level: 'info', text: `Secret files: ${secretPaths.join(', ')}.` });
  }

  private async runPrepare(
    input: AgentInput,
    repo: RepositoryInput,
    secretEnv: Record<string, string>,
    ctx: AgentContext,
    stepName: string,
  ): Promise<AgentResult | null> {
    const p = input.prepare;
    if (!p) return null;
    const { runner, workspace, emit, signal } = ctx;
    emit('factory', {
      type: 'log',
      level: 'info',
      text: `Running the prepare script of the project (${scriptRef(p)}, limit ${p.maxSeconds} s).`,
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
        env: {
          ...secretEnv,
          FACTORY_BASE_SHA: repo.baseSha,
          FACTORY_BRANCH: repo.branch,
          FACTORY_ROUND: String(input.round),
          FACTORY_STEP: stepName,
          FACTORY_WITH: repo.with.map((w) => w.path).join(' '),
        },
      },
    );
    if (timedOut || exitCode !== 0) {
      const why = timedOut ? `went above its limit of ${p.maxSeconds} s` : `failed with exit code ${exitCode}`;
      const last = tail.slice(-5).join(' | ');
      return failedResult(`The prepare script ${scriptRef(p)} ${why}${last ? `: ${last}` : '.'}`, {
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
    reconnect: boolean,
  ): Promise<{ exitCode: number }> {
    const { runner, workspace, emit, signal } = session.ctx;
    if (reconnect) {
      emit('runner', { type: 'log', level: 'info', text: 'Connected again to the agent process.' });
    } else {
      const model = this.modelFor(input.step.model);
      emit('agent', {
        type: 'message',
        role: 'system',
        text: `${this.label}, role ${input.step.role}, round ${input.round}, attempt ${input.attempt}.`,
      });
      await runner.execDetached(workspace, startAgentCommand(this.command(input, model)), {
        signal,
        env: { ...secretEnv, ...input.mcp?.env, ...this.credentials() },
      });
    }
    const agentRun = await runner.follow(workspace, {
      fromLine: 1,
      signal,
      onStdout: (line, streamLine) => {
        for (const e of parser.push(line)) emit('agent', { ...e, streamLine });
      },
    });
    if (signal.aborted) throw new AbortError();
    const stderr = await runner.copyOut(workspace, ['run/stderr.log'], { signal });
    const text = stderr['run/stderr.log'];
    if (text) for (const line of new TextDecoder().decode(text).split('\n')) session.log.runnerLog('warn')(line);
    return agentRun;
  }

  private async removeSecrets(session: AgentRunSession, secretPaths: string[]): Promise<void> {
    if (!secretPaths.length) return;
    await session.mustExec(
      removeSecretsCommand(secretPaths),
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
    const asksRepos = declared?.outcome === 'needs_repos';
    const read: RoleRead = asksRepos
      ? { ok: true }
      : ROLE_CONTRACTS[role].read(out, {
          emit,
          maxStories: this.maxStories(),
          withPaths: session.repo.with.map((w) => w.path),
          withSelection: input.withSelection,
        });
    if (!read.ok) return fail(read.error);
    const { findings = [] as Finding[], plan, triage, repos } = read;
    const replies =
      (writesSpec(role) && withRoleFields(input).comments?.length) ||
      (role === 'code' && withRoleFields(input).prReview?.comments.length)
        ? readReplies(out, emit)
        : undefined;
    const { branchBundle, withBundles, branchHasCommits } = collectBundles(out, session.repo);
    const problemFile = out['out/problem.md'];
    const decided = decideOutcome({
      role,
      declared,
      lastAnswer: parser.result.text,
      branchHasCommits,
      problemText: problemFile ? new TextDecoder().decode(problemFile) : null,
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
      ...(repos !== undefined ? { repos } : {}),
    };
  }
}
