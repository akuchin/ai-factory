import type { IssueSnapshot } from '../domain/issue';
import type { FileBundle } from '../files/bundle';
import { loadScript } from '../scripts';
import type { AgentInput, RepositoryInput, ShallowInfo } from './types';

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

export function issueMarkdown(issue: IssueSnapshot, unshown: string[] = []): string {
  const parts = issue.comments.map((c) => `### ${c.author} at ${c.createdAt}\n\n${c.body}`);
  if (issue.hiddenComments)
    parts.push(`${issue.hiddenComments} comments of users with no access to the repository are not shown.`);
  const commentsBlock = parts.length ? `\n## Comments\n\n${parts.join('\n\n')}\n` : '';
  const list = unshown.map((line) => `- ${line}`).join('\n');
  const intro = '## Attachments\n\nThe text does not show these attachments of the issue:';
  const unshownBlock = list ? `\n${intro}\n\n${list}\n` : '';
  return `# ${issue.title}\n\nIssue: ${issue.url}\n\n${issue.body}\n${commentsBlock}${unshownBlock}`;
}

const checkoutFile = (base: string, c: { shallow?: ShallowInfo }): string =>
  `${base}${c.shallow ? '.git.tar' : '.bundle'}`;

function prepareFiles(prepare: { script: string } | null | undefined): FileBundle {
  if (!prepare) return {};
  return { 'in/prepare.sh': enc.encode(prepare.script), 'in/prepare-run.sh': enc.encode(PREPARE_SCRIPT) };
}

function withFiles(checkouts: RepositoryInput['with']): FileBundle {
  if (!checkouts.length) return {};
  const lines = checkouts.map((w) =>
    [w.path, w.repo, w.defaultBranch, w.branchTip ?? '-', w.branchTip ?? w.baseSha].join('\t'),
  );
  const files: FileBundle = { 'in/with.tsv': enc.encode(`${lines.join('\n')}\n`) };
  for (const w of checkouts) files[checkoutFile(`in/with/${w.path}`, w)] = w.bundle;
  return files;
}

export function inputBundle(input: AgentInput, repo: RepositoryInput): FileBundle {
  const files: FileBundle = {
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/finish.sh': enc.encode(FINISH_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
  };
  files[checkoutFile('in/repo', repo)] = repo.bundle;
  if (!input.onboarding) files['in/issue.md'] = enc.encode(issueMarkdown(input.issue, input.issueAttachments?.unshown));
  for (const file of input.issueAttachments?.files ?? []) files[`in/attachments/${file.name}`] = file.content;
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
  Object.assign(files, prepareFiles(input.prepare));
  if (repo.commitMessage) {
    const { pattern, flags, prefix } = repo.commitMessage;
    files['in/commit-message.json'] = enc.encode(JSON.stringify({ pattern, flags, prefix }, null, 2));
    files['in/hooks/commit-msg'] = enc.encode(COMMIT_MSG_HOOK);
  }
  return Object.assign(files, withFiles(repo.with));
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
  const names = Object.keys(files)
    .filter((p) => p.startsWith('in/') && !p.startsWith('in/with/'))
    .map((p) => p.slice('in/'.length).replace(/^attachments\/.*/, 'attachments/'))
    .filter((name) => !SCRIPT_INPUTS.has(name));
  return [...new Set(names)];
}

export function environmentInputBundle(
  repo: RepositoryInput,
  prepare: { script: string } | null | undefined,
): FileBundle {
  return {
    'in/setup.sh': enc.encode(SETUP_SCRIPT),
    'in/lib.sh': enc.encode(LIB_SCRIPT),
    [checkoutFile('in/repo', repo)]: repo.bundle,
    ...prepareFiles(prepare),
    ...withFiles(repo.with),
  };
}
