import type { IssueSnapshot } from '../domain/issue';
import type { FileBundle } from '../runner/types';
import { loadScript } from '../scripts';
import { type AgentInput, type ShallowInfo, type RepositoryInput, withRoleFields } from './types';

const enc = new TextEncoder();

const SETUP_SCRIPT = loadScript('setup.sh');
const PREPARE_SCRIPT = loadScript('prepare-run.sh');
const FINISH_SCRIPT = loadScript('finish.sh');
const LIB_SCRIPT = loadScript('lib.sh');
const COMMIT_MSG_HOOK = loadScript('commit-msg');

export const EXECUTABLE_INPUTS = ['in/check.sh', 'in/prepare.sh', 'in/hooks/commit-msg'];

const INSTALL_SECRETS_SCRIPT = loadScript('install-secrets.sh');
const START_AGENT_SCRIPT = loadScript('start-agent.sh');

export function installSecretsCommand(paths: string[]): string[] {
  return ['sh', '-c', INSTALL_SECRETS_SCRIPT, 'sh', ...paths];
}

export function removeSecretsCommand(paths: string[]): string[] {
  return ['rm', '-f', '--', ...paths];
}

export function startAgentCommand(command: string[]): string[] {
  return ['sh', '-c', START_AGENT_SCRIPT, 'sh', ...command];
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
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/finish.sh': enc.encode(FINISH_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
  };
  files[checkoutFile('in/repo', repo)] = repo.bundle;
  if (!input.onboarding) files['in/issue.md'] = enc.encode(issueMarkdown(input.issue));
  if (input.onboarding?.proposal)
    files['in/proposal.json'] = enc.encode(JSON.stringify(input.onboarding.proposal, null, 2));
  if (input.onboarding?.feedback)
    files['in/smoke-report.json'] = enc.encode(JSON.stringify(input.onboarding.feedback, null, 2));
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
  if (input.ciFailures) files['in/ci-failures.md'] = enc.encode(input.ciFailures);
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
