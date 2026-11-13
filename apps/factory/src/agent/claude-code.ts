import { type Finding, type FindingSeverity, type RunOutcome } from '@ai-factory/shared';
import { z } from 'zod';
import type { FileBundle } from '../runner/types';
import { AbortError } from '../util';
import { ClaudeStreamParser } from './claude-stream';
import { buildPrompt } from './prompts';
import type { Agent, AgentContext, AgentInput, AgentResult, IssueSnapshot } from './types';

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface ClaudeCodeSettings {
  /** A model alias or a full model name. Empty: the default model of Claude Code. */
  model?: string;
  /** The names of the environment variables with the credentials, for example CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY. */
  credentialEnv: string[];
  image: string;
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

/** Prepares /work/repo from the bundle. The values come from environment variables, not from the script text. */
const SETUP_SCRIPT = `set -eu
mkdir -p /work/out
git init -q /work/repo
cd /work/repo
git config user.name "$FACTORY_GIT_NAME"
git config user.email "$FACTORY_GIT_EMAIL"
git remote add origin "$FACTORY_REPO_URL"
if [ -n "$FACTORY_BRANCH_TIP" ]; then
  git fetch -q --no-tags /work/in/repo.bundle "+refs/remotes/origin/$FACTORY_BASE:refs/remotes/origin/$FACTORY_BASE" "+refs/heads/$FACTORY_BRANCH:refs/heads/$FACTORY_BRANCH"
  git checkout -q "$FACTORY_BRANCH"
else
  git fetch -q --no-tags /work/in/repo.bundle "+refs/remotes/origin/$FACTORY_BASE:refs/remotes/origin/$FACTORY_BASE"
  git checkout -q -b "$FACTORY_BRANCH" "origin/$FACTORY_BASE"
fi
rm -f /work/in/repo.bundle
echo "Repository ready: $(git log -1 --format='%h %s') on $FACTORY_BRANCH"
`;

/** Commits what the agent left and puts the new commits of the task branch in a bundle. */
const FINISH_SCRIPT = `set -eu
cd /work/repo
git add -A
if ! git diff --cached --quiet; then
  git commit -q -m "Add the changes that the agent did not commit"
  echo "Committed the changes that the agent left."
fi
tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
# The commits must not name a co-author. Remove such lines from the new commits.
if [ "$tip" != "$FACTORY_START" ] && git log --format=%B "$FACTORY_START..$tip" | grep -qi '^co-authored-by:'; then
  FILTER_BRANCH_SQUELCH_WARNING=1 git filter-branch -f --msg-filter "sed '/^[Cc][Oo]-[Aa][Uu][Tt][Hh][Oo][Rr][Ee][Dd]-[Bb][Yy]:/d'" "$FACTORY_START..refs/heads/$FACTORY_BRANCH" >/dev/null
  echo "Removed co-author lines from the commit messages."
  tip=$(git rev-parse "refs/heads/$FACTORY_BRANCH")
fi
if [ "$tip" = "$FACTORY_START" ]; then
  echo "No new commits on $FACTORY_BRANCH."
  exit 0
fi
git bundle create -q /work/out/branch.bundle "refs/heads/$FACTORY_BRANCH" "^$FACTORY_START"
echo "New commits on $FACTORY_BRANCH:"
git log --format='%h %s' "$FACTORY_START..$tip"
`;

export function issueMarkdown(issue: IssueSnapshot): string {
  const comments = issue.comments.map((c) => `### ${c.author} at ${c.createdAt}\n\n${c.body}`).join('\n\n');
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${comments ? `\n## Comments\n\n${comments}\n` : ''}`;
}

/**
 * Claude Code in headless mode: "claude -p --output-format stream-json".
 * It runs in the container as the user "agent". The container has the repository as a bundle and no GitHub token.
 */
export class ClaudeCodeAgent implements Agent {
  readonly id = 'claude-code';
  readonly needsRepository = true;
  readonly defaultImage: string;

  constructor(
    private readonly settings: ClaudeCodeSettings,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    this.defaultImage = settings.image;
  }

  private credentials(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const name of this.settings.credentialEnv) {
      const v = this.env[name];
      if (v) out[name] = v;
    }
    if (Object.keys(out).length === 0) {
      throw new Error(`Set one of these environment variables for Claude Code: ${this.settings.credentialEnv.join(', ')}.`);
    }
    return out;
  }

  async run(input: AgentInput, ctx: AgentContext): Promise<AgentResult> {
    const { runner, workspace, emit, signal } = ctx;
    const repo = input.repository;
    if (!repo) throw new Error('The Claude Code agent needs the repository.');
    const role = input.step.role;
    const credentials = this.credentials();

    const prompt = buildPrompt({
      role,
      branch: repo.branch,
      defaultBranch: repo.defaultBranch,
      round: input.round,
      hasSpec: input.spec !== null,
      hasNotes: input.checkpoint !== null,
      hasFindings: input.findings.length > 0,
      comments: input.comments.length,
      hasProblem: input.problem !== null,
      specBase: input.specBase,
      hasInstruction: input.instruction !== null,
      hasCheck: input.check !== null,
      instructions: input.step.instructions,
      extraInstructions: input.step.extraInstructions,
    });
    emit('factory', { type: 'log', level: 'info', text: `Prompt:\n${prompt}` });
    const files: FileBundle = {
      'in/issue.md': enc.encode(issueMarkdown(input.issue)),
      'in/prompt.md': enc.encode(prompt),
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
    await runner.copyIn(workspace, files);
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

    // The prompt goes through stdin, so its size has no limit of the command line.
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'];
    // No co-author line or other attribution in commits and PRs.
    args.push('--settings', JSON.stringify({ attribution: { commit: '', pr: '', sessionUrl: false } }));
    args.push('--max-budget-usd', String(input.step.maxCostUsd));
    if (this.settings.model) args.push('--model', this.settings.model);
    const quoted = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    const parser = new ClaudeStreamParser();
    emit('agent', { type: 'message', role: 'system', text: `Claude Code, role ${role}, round ${input.round}, attempt ${input.attempt}.` });
    const claude = await runner.exec(workspace, ['sh', '-c', `cd /work/repo && exec claude ${quoted} < /work/in/prompt.md`], {
      signal,
      env: credentials,
      onStdout: (line) => {
        for (const e of parser.push(line)) emit('agent', e);
      },
      onStderr: runnerLog('warn'),
    });
    if (signal.aborted) throw new AbortError();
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

    const usage = parser.usage();
    const fail = (error: string, summary = 'The agent run failed.'): AgentResult => ({
      outcome: 'failed',
      summary,
      error,
      checkpoint: null,
      outputs: out,
      findings: [],
      usage,
    });

    if (!parser.result) return fail(`Claude Code stopped with exit code ${claude.exitCode} and gave no result${tail()}`);
    if (parser.result.isError || claude.exitCode !== 0) {
      return fail(`Claude Code returned an error (${parser.result.subtype || `exit code ${claude.exitCode}`}): ${parser.result.text.slice(0, 500)}`);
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
    let outcome: RunOutcome = declared?.outcome ?? 'succeeded';
    let error = declared?.error;
    if (role === 'code' && outcome === 'succeeded' && !branchBundle && !repo.branchTip) {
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
      branchBundle,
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
