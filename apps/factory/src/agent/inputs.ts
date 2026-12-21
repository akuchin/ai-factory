import type { IssueSnapshot } from '../domain/issue';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileBundle } from '../runner/types';
import { shQuote } from './shell';
import { type AgentInput, type ShallowInfo, type RepositoryInput, withRoleFields } from './types';

const enc = new TextEncoder();

const SCRIPTS_DIR = new URL('../../scripts/', import.meta.url);

function readScript(name: string): string {
  try {
    return readFileSync(new URL(name, SCRIPTS_DIR), 'utf8');
  } catch (err) {
    throw new Error(`The factory script ${name} is not in ${fileURLToPath(SCRIPTS_DIR)}.`, { cause: err });
  }
}

const SETUP_SCRIPT = readScript('setup.sh');
const PREPARE_SCRIPT = readScript('prepare-run.sh');
const FINISH_SCRIPT = readScript('finish.sh');
const LIB_SCRIPT = readScript('lib.sh');
const COMMIT_MSG_HOOK = readScript('commit-msg');

export const EXECUTABLE_INPUTS = ['in/check.sh', 'in/prepare.sh', 'in/hooks/commit-msg'];

export function secretsInstallScript(paths: string[]): string {
  const lines = paths.map((p, i) => `install -D -m 600 /work/in/secrets/${i} ${shQuote(p)}`);
  return `set -eu\n${lines.join('\n')}\nrm -rf /work/in/secrets\n`;
}

export function secretsRemoveScript(paths: string[]): string {
  return `rm -f ${paths.map(shQuote).join(' ')}\n`;
}

export function issueMarkdown(issue: IssueSnapshot): string {
  const parts = issue.comments.map((c) => `### ${c.author} at ${c.createdAt}\n\n${c.body}`);
  if (issue.hiddenComments)
    parts.push(`${issue.hiddenComments} comments of users with no access to the repository are not shown.`);
  const commentsBlock = parts.length ? `\n## Comments\n\n${parts.join('\n\n')}\n` : '';
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${commentsBlock}`;
}

const checkoutFile = (base: string, c: { shallow?: ShallowInfo }): string =>
  `${base}${c.shallow ? '.git.tar' : '.bundle'}`;

export function inputBundle(agentInput: AgentInput, repo: RepositoryInput): FileBundle {
  const input = withRoleFields(agentInput);
  const files: FileBundle = {
    'in/issue.md': enc.encode(issueMarkdown(input.issue)),
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/finish.sh': enc.encode(FINISH_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
  };
  files[checkoutFile('in/repo', repo)] = repo.bundle;
  if (input.spec !== null) files['in/spec.md'] = enc.encode(input.spec);
  if (input.checkpoint) files['in/notes.md'] = input.checkpoint;
  if (input.findings.length) files['in/findings.json'] = enc.encode(JSON.stringify(input.findings, null, 2));
  if (input.comments?.length) {
    const list = input.comments.map((c) => ({ id: c.id, author: c.author, block: c.blockText, comment: c.body }));
    files['in/comments.json'] = enc.encode(JSON.stringify(list, null, 2));
  }
  if (input.problem != null) files['in/problem.md'] = enc.encode(input.problem);
  if (input.specBase)
    files['in/spec-base.txt'] = enc.encode(
      `last spec version: ${input.specBase.old}\ncurrent base: ${input.specBase.current}\n`,
    );
  if (input.instruction != null) files['in/instruction.md'] = enc.encode(input.instruction);
  if (input.prReview) files['in/pr-review.json'] = enc.encode(JSON.stringify(input.prReview, null, 2));
  if (input.prTests?.length) files['in/pr-tests.json'] = enc.encode(JSON.stringify(input.prTests, null, 2));
  if (input.epic) files['in/epic.json'] = enc.encode(JSON.stringify(input.epic, null, 2));
  if (input.check) files['in/check.sh'] = enc.encode(input.check.script);
  if (input.prepare) {
    files['in/prepare.sh'] = enc.encode(input.prepare.script);
    files['in/prepare-run.sh'] = enc.encode(PREPARE_SCRIPT);
  }
  if (repo.commitMessage) {
    const { pattern, flags, prefix } = repo.commitMessage;
    files['in/commit-message.json'] = enc.encode(JSON.stringify({ pattern, flags, prefix }, null, 2));
    files['in/hooks/commit-msg'] = enc.encode(COMMIT_MSG_HOOK);
  }
  if (repo.with.length) {
    const lines = repo.with.map((w) =>
      [w.path, w.repo, w.defaultBranch, w.branchTip ?? '-', w.branchTip ?? w.baseSha].join('\t'),
    );
    files['in/with.tsv'] = enc.encode(`${lines.join('\n')}\n`);
    for (const w of repo.with) files[checkoutFile(`in/with/${w.path}`, w)] = w.bundle;
  }
  return files;
}

const SCRIPT_INPUTS = new Set([
  'prompt.md',
  'setup.sh',
  'finish.sh',
  'repo.bundle',
  'repo.git.tar',
  'prepare-run.sh',
  'lib.sh',
  'with.tsv',
  'commit-message.json',
  'hooks/commit-msg',
]);

export function agentInputs(files: FileBundle): string[] {
  return Object.keys(files)
    .filter((p) => p.startsWith('in/') && !p.startsWith('in/with/'))
    .map((p) => p.slice('in/'.length))
    .filter((name) => !SCRIPT_INPUTS.has(name));
}

export function environmentInputBundle(o: {
  repo: {
    bundle: Uint8Array;
    with: { path: string; repo: string; defaultBranch: string; baseSha: string; bundle: Uint8Array }[];
  };
  prepare: string | null;
}): FileBundle {
  const files: FileBundle = {
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
    'in/repo.bundle': o.repo.bundle,
  };
  if (o.prepare !== null) {
    files['in/prepare.sh'] = enc.encode(o.prepare);
    files['in/prepare-run.sh'] = enc.encode(PREPARE_SCRIPT);
  }
  if (o.repo.with.length) {
    const lines = o.repo.with.map((w) => [w.path, w.repo, w.defaultBranch, '-', w.baseSha].join('\t'));
    files['in/with.tsv'] = enc.encode(`${lines.join('\n')}\n`);
    for (const w of o.repo.with) files[`in/with/${w.path}.bundle`] = w.bundle;
  }
  return files;
}
