import {
  DEFAULT_MODEL_TIER,
  type EventBody,
  type Finding,
  type FindingSeverity,
  type ModelTier,
  type RunOutcome,
  type StepRole,
  type Usage,
  ZERO_USAGE,
} from '@ai-factory/shared';
import { z } from 'zod';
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

/**
 * Prepares /work/repo from the bundle, and each "with" repository in /work/repo/<path>.
 * The values come from environment variables and from /work/in/with.tsv, not from the script text.
 * with.tsv has one line for each repository: path, owner/name, base branch, branch tip or "-", start commit.
 */
const SETUP_SCRIPT = `set -eu
mkdir -p /work/out
# checkout <folder> <bundle> <base branch> <branch tip or empty> <remote address>
checkout() {
  git init -q "$1"
  cd "$1"
  git config user.name "$FACTORY_GIT_NAME"
  git config user.email "$FACTORY_GIT_EMAIL"
  git remote add origin "$5"
  if [ -n "$4" ]; then
    git fetch -q --no-tags "$2" "+refs/remotes/origin/$3:refs/remotes/origin/$3" "+refs/heads/$FACTORY_BRANCH:refs/heads/$FACTORY_BRANCH"
    git checkout -q "$FACTORY_BRANCH"
  else
    git fetch -q --no-tags "$2" "+refs/remotes/origin/$3:refs/remotes/origin/$3"
    git checkout -q -b "$FACTORY_BRANCH" "origin/$3"
  fi
  rm -f "$2"
  echo "Repository ready in $1: $(git log -1 --format='%h %s') on $FACTORY_BRANCH"
}
checkout /work/repo /work/in/repo.bundle "$FACTORY_BASE" "$FACTORY_BRANCH_TIP" "$FACTORY_REPO_URL"
if [ -f /work/in/with.tsv ]; then
  tab=$(printf '\\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    [ "$tip" != "-" ] || tip=""
    if [ -e "/work/repo/$path" ]; then
      echo "The main repository already has /work/repo/$path. Set another path for $repo in factory.yaml." >&2
      exit 1
    fi
    # The main repository must not take the checkout as its own files.
    echo "/$path/" >> /work/repo/.git/info/exclude
    checkout "/work/repo/$path" "/work/in/with/$path.bundle" "$base" "$tip" "https://github.com/$repo.git" </dev/null
  done < /work/in/with.tsv
fi
`;

/** The input files that the container gets as executable files: the scripts of the project. */
const EXECUTABLE_INPUTS = ['in/check.sh', 'in/prepare.sh'];

/**
 * Runs the prepare script of the project in /work/repo. Then, in each repository:
 * - a change of a file that Git tracks stops the run: the preparation must not change the code;
 * - the new files that Git does not ignore go to .git/info/exclude, so the commits of the agent do not take them.
 */
const PREPARE_SCRIPT = `set -eu
cd /work/repo
# The script is executable: its "#!" line selects the interpreter, for example bash.
/work/in/prepare.sh
# guard <folder>
guard() {
  cd "$1"
  changed=$(git status --porcelain --untracked-files=no)
  if [ -n "$changed" ]; then
    echo "The prepare script changed files that Git tracks in $1. Change the script, for example use a frozen lock file:" >&2
    printf '%s\\n' "$changed" >&2
    exit 3
  fi
  new=$(git ls-files --others --exclude-standard --directory)
  if [ -n "$new" ]; then
    printf '%s\\n' "$new" | sed 's#^#/#' >> .git/info/exclude
    echo "The commits will not take the new files of the prepare script in $1:"
    printf '%s\\n' "$new" | sed 's/^/  /'
  fi
}
guard /work/repo
if [ -f /work/in/with.tsv ]; then
  tab=$(printf '\\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    guard "/work/repo/$path" </dev/null
  done < /work/in/with.tsv
fi
`;

/** Commits what the agent left and puts the new commits of the task branch in a bundle, for each repository. */
const FINISH_SCRIPT = `set -eu
# collect <folder> <start commit> <bundle>
collect() {
  if [ ! -d "$1/.git" ]; then
    echo "The checkout $1 does not exist any more." >&2
    return 1
  fi
  cd "$1"
  git add -A
  if ! git diff --cached --quiet; then
    git commit -q -m "Add the changes that the agent did not commit"
    echo "Committed the changes that the agent left in $1."
  fi
  tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
  # The commits must not name a co-author. Remove such lines from the new commits.
  if [ "$tip" != "$2" ] && git log --format=%B "$2..$tip" | grep -qi '^co-authored-by:'; then
    FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter "sed '/^[Cc][Oo]-[Aa][Uu][Tt][Hh][Oo][Rr][Ee][Dd]-[Bb][Yy]:/d'" "$2..refs/heads/$FACTORY_BRANCH" >/dev/null
    echo "Removed co-author lines from the commit messages in $1."
    tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
  fi
  if [ "$tip" = "$2" ]; then
    echo "No new commits on $FACTORY_BRANCH in $1."
    return 0
  fi
  git bundle create -q "$3" "refs/heads/$FACTORY_BRANCH" "^$2"
  echo "New commits on $FACTORY_BRANCH in $1:"
  git log --format='%h %s' "$2..$tip"
}
if [ -f /work/in/with.tsv ]; then
  mkdir -p /work/out/with
  tab=$(printf '\\t')
  while IFS="$tab" read -r path repo base tip start; do
    [ -n "$path" ] || continue
    collect "/work/repo/$path" "$start" "/work/out/with/$path.bundle" </dev/null
  done < /work/in/with.tsv
fi
collect /work/repo "$FACTORY_START" /work/out/branch.bundle
`;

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
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${comments ? `\n## Comments\n\n${comments}\n` : ''}`;
}

/** The files that the factory copies to /work/in before the run. The prompt goes in later as prompt.md. */
export function inputBundle(input: AgentInput, repo: RepositoryInput): FileBundle {
  const files: FileBundle = {
    'in/issue.md': enc.encode(issueMarkdown(input.issue)),
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/finish.sh': enc.encode(FINISH_SCRIPT),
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
  if (input.specBase) files['in/spec-base.txt'] = enc.encode(`last spec version: ${input.specBase.old}\ncurrent base: ${input.specBase.current}\n`);
  if (input.instruction !== null) files['in/instruction.md'] = enc.encode(input.instruction);
  if (input.check) files['in/check.sh'] = enc.encode(input.check.script);
  if (input.prepare) {
    files['in/prepare.sh'] = enc.encode(input.prepare.script);
    files['in/prepare-run.sh'] = enc.encode(PREPARE_SCRIPT);
  }
  if (repo.with.length) {
    const lines = repo.with.map((w) => [w.path, w.repo, w.defaultBranch, w.branchTip ?? '-', w.branchTip ?? w.baseSha].join('\t'));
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
const SCRIPT_INPUTS = new Set(['prompt.md', 'setup.sh', 'finish.sh', 'repo.bundle', 'prepare-run.sh', 'with.tsv']);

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
      throw new Error(`Set one of these environment variables for ${this.label}: ${this.settings.credentialEnv.join(', ')}.`);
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
    const { runner, workspace, emit, signal } = ctx;
    const repo = input.repository;
    if (!repo) throw new Error(`The ${this.label} agent needs the repository.`);
    const role = input.step.role;
    const credentials = this.credentials();
    const secrets = input.secrets ?? { files: [], env: {} };
    const secretPaths = secrets.files.map((f) => f.path);

    const files = inputBundle(input, repo);

    const { text: prompt, templates } = this.prompts.render({
      role,
      branch: repo.branch,
      defaultBranch: repo.defaultBranch,
      round: input.round,
      inputs: agentInputs(files),
      specBase: input.specBase,
      secrets: [...secretPaths, ...Object.keys(secrets.env).map((n) => `$${n}`)],
      instructions: input.step.instructions,
      extraInstructions: input.step.extraInstructions,
      with: repo.with.map((w) => ({ repo: w.repo, path: w.path, defaultBranch: w.defaultBranch })),
    });
    emit('factory', { type: 'log', level: 'info', text: `Prompt (${templates.join(', ')}):\n${prompt}` });
    files['in/prompt.md'] = enc.encode(prompt);
    // The project scripts are executable, so their "#!" line selects the interpreter (for example bash).
    const scripts: FileBundle = {};
    for (const k of EXECUTABLE_INPUTS) if (files[k]) { scripts[k] = files[k]; delete files[k]; }
    await runner.copyIn(workspace, files);
    if (Object.keys(scripts).length) await runner.copyIn(workspace, scripts, 0o755);
    Object.assign(files, scripts);
    emit('runner', { type: 'log', level: 'info', text: `Copied the input: ${Object.keys(files).join(', ')}.` });

    const stderrTail: string[] = [];
    const runnerLog = (level: 'info' | 'warn') => (line: string) => {
      if (!line.trim()) return;
      emit('runner', { type: 'log', level, text: line });
      if (level === 'warn') {
        stderrTail.push(line);
        if (stderrTail.length > 5) stderrTail.shift();
      }
    };
    const tail = () => (stderrTail.length ? `: ${stderrTail.join(' | ')}` : '.');
    const start = repo.branchTip ?? repo.baseSha;
    const gitEnv = {
      FACTORY_GIT_NAME: repo.gitAuthor.name,
      FACTORY_GIT_EMAIL: repo.gitAuthor.email,
      FACTORY_REPO_URL: `https://github.com/${input.issue.repo}.git`,
      FACTORY_BASE: repo.defaultBranch,
      FACTORY_BRANCH: repo.branch,
      FACTORY_BRANCH_TIP: repo.branchTip ?? '',
      FACTORY_START: start,
    };
    const setup = await runner.exec(workspace, ['sh', '/work/in/setup.sh'], {
      signal,
      env: gitEnv,
      onStdout: runnerLog('info'),
      onStderr: runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
    if (setup.exitCode !== 0) throw new Error(`The repository setup failed with exit code ${setup.exitCode}${tail()}`);

    if (secrets.files.length) {
      const staged: FileBundle = {};
      secrets.files.forEach((f, i) => (staged[`in/secrets/${i}`] = f.content));
      await runner.copyIn(workspace, staged, 0o600);
      const r = await runner.exec(workspace, ['sh', '-c', secretsInstallScript(secretPaths)], {
        signal,
        onStdout: runnerLog('info'),
        onStderr: runnerLog('warn'),
      });
      if (signal.aborted) throw new AbortError();
      if (r.exitCode !== 0) throw new Error(`Cannot put the secret files in the container (exit code ${r.exitCode})${tail()}`);
      emit('runner', { type: 'log', level: 'info', text: `Secret files: ${secretPaths.join(', ')}.` });
    }

    if (input.prepare) {
      const p = input.prepare;
      emit('factory', { type: 'log', level: 'info', text: `Running the prepare script of the project (${p.source}, limit ${p.maxSeconds} s).` });
      const lines: string[] = [];
      const keep = (level: 'info' | 'warn') => (line: string) => {
        if (!line.trim()) return;
        emit('runner', { type: 'log', level, text: `[prepare] ${line}` });
        lines.push(line);
        if (lines.length > 20) lines.shift();
      };
      const ac = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, p.maxSeconds * 1000);
      const onParent = () => ac.abort();
      signal.addEventListener('abort', onParent, { once: true });
      const started = Date.now();
      let exitCode = -1;
      try {
        ({ exitCode } = await runner.exec(workspace, ['sh', '/work/in/prepare-run.sh'], {
          signal: ac.signal,
          // No GitHub token and no model token. The project secrets of the step and the facts of the run.
          env: { ...secrets.env, FACTORY_BASE_SHA: repo.baseSha, FACTORY_BRANCH: repo.branch, FACTORY_ROUND: String(input.round), FACTORY_STEP: role },
          onStdout: keep('info'),
          onStderr: keep('warn'),
        }));
      } catch (err) {
        if (signal.aborted || !timedOut) throw err;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onParent);
      }
      if (signal.aborted) throw new AbortError();
      const seconds = Math.round((Date.now() - started) / 1000);
      if (timedOut || exitCode !== 0) {
        const why = timedOut ? `went above its limit of ${p.maxSeconds} s` : `failed with exit code ${exitCode}`;
        const last = lines.slice(-5).join(' | ');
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
    }

    const model = this.modelFor(input.step.model ?? DEFAULT_MODEL_TIER);
    const quoted = this.command(input, model)
      .map((a) => `'${a.replace(/'/g, `'\\''`)}'`)
      .join(' ');
    const parser = this.stream();
    emit('agent', { type: 'message', role: 'system', text: `${this.label}, role ${role}, round ${input.round}, attempt ${input.attempt}.` });
    // The prompt goes through stdin, so its size has no limit of the command line.
    const agentRun = await runner.exec(workspace, ['sh', '-c', `cd /work/repo && exec ${quoted} < /work/in/prompt.md`], {
      signal,
      env: { ...secrets.env, ...credentials },
      onStdout: (line) => {
        for (const e of parser.push(line)) emit('agent', e);
      },
      onStderr: runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
    if (secretPaths.length) {
      const r = await runner.exec(workspace, ['sh', '-c', secretsRemoveScript(secretPaths)], { signal, onStderr: runnerLog('warn') });
      if (r.exitCode !== 0) throw new Error(`Cannot remove the secret files (exit code ${r.exitCode})${tail()}`);
    }
    if (parser.result?.text) emit('agent', { type: 'message', role: 'assistant', text: parser.result.text.slice(0, 4000) });

    if (role === 'code') {
      const finish = await runner.exec(workspace, ['sh', '/work/in/finish.sh'], {
        signal,
        env: gitEnv,
        onStdout: runnerLog('info'),
        onStderr: runnerLog('warn'),
      });
      if (signal.aborted) throw new AbortError();
      if (finish.exitCode !== 0) throw new Error(`Cannot collect the commits: exit code ${finish.exitCode}${tail()}`);
    }

    const out = await runner.copyOut(workspace, ['out']);
    for (const [name, content] of Object.entries(out)) emit('agent', { type: 'artifact', name, bytes: content.length });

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

    if (!parser.result) return fail(`${this.label} stopped with exit code ${agentRun.exitCode} and gave no result${tail()}`);
    if (parser.result.isError || agentRun.exitCode !== 0) {
      return fail(`${this.label} returned an error (${parser.result.subtype || `exit code ${agentRun.exitCode}`}): ${parser.result.text.slice(0, 500)}`);
    }

    let declared: z.infer<typeof ResultFile> | null = null;
    const resultFile = out['out/result.json'];
    if (resultFile) {
      const parsed = ResultFile.safeParse(safeJson(dec.decode(resultFile)));
      if (parsed.success) declared = parsed.data;
      else emit('factory', { type: 'log', level: 'warn', text: 'out/result.json is not correct. The factory ignores it.' });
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
      else emit('factory', { type: 'log', level: 'warn', text: 'out/replies.json is missing or not correct. The comments get no reply.' });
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
      checkpoint: keepsNotes && (outcome === 'succeeded' || outcome === 'blocked') ? (out['out/notes.md'] ?? null) : null,
      outputs: out,
      findings,
      usage,
      model: parser.model ?? undefined,
      branchBundle,
      withBundles,
      replies,
      problem: outcome === 'blocked' ? (problemFile ? dec.decode(problemFile) : (error ?? declared?.summary ?? 'The agent gave no report.')) : undefined,
    };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}