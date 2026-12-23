import type { OnboardingNote, OnboardingReport, OnboardingRound } from '@ai-factory/shared';

export const MAX_BODY = 60_000;
const MAX_TITLE = 200;
const MAX_DETAIL = 1_500;
const MAX_LOG = 3_000;
const MAX_COMMAND = 300;
const MAX_NOTES = 20;
const MAX_COMMANDS = 100;
export const CUT = '[cut]';

type Redact = (text: string) => string;

function exitOf(ok: boolean | null): string {
  if (ok === null) return '?';
  return ok ? 'ok' : 'failed';
}

export function onboardingPrBody(report: OnboardingReport, reason: string | null, redact: Redact): string {
  const clean = (text: string) => redact(text).replace(/@(?=[A-Za-z0-9_])/g, '@\u200b');
  const line = (text: string, max = MAX_TITLE) => {
    const one = clean(text).replace(/\s+/g, ' ').replace(/`/g, "'").replace(/</g, '&lt;').trim();
    return one.length > max ? `${one.slice(0, max)} ${CUT}` : one;
  };
  const block = (text: string, max: number, keep: 'start' | 'end' = 'start') => {
    let body = clean(text);
    if (body.length > max) body = keep === 'start' ? `${body.slice(0, max)}\n${CUT}` : `${CUT}\n${body.slice(-max)}`;
    const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}text\n${body}\n${fence}`;
  };
  const notes = (title: string, list: OnboardingNote[]): string[] => [
    `## ${title}`,
    ...(list.length ? [] : ['None.']),
    ...list.slice(0, MAX_NOTES).map((n) => `**${line(n.title)}**\n\n${block(n.detail, MAX_DETAIL)}`),
    ...(list.length > MAX_NOTES ? [`${CUT} ${list.length - MAX_NOTES} more.`] : []),
  ];
  const round = (r: OnboardingRound): string[] => [
    [
      `### Round ${r.round}: ${r.result}`,
      ...r.steps.map((s) => `- ${s.id}: ${s.status}, exit code ${s.exitCode ?? 'none'}, ${s.seconds} s`),
    ].join('\n'),
    ...r.steps
      .filter((s) => s.status === 'fail')
      .map((s) => `${line(s.detail, MAX_DETAIL)}\n\n${block(s.tail.join('\n'), MAX_LOG, 'end')}`),
    ...(r.errors.length ? [block(r.errors.join('\n'), MAX_LOG)] : []),
  ];
  const commands = report.commands
    .slice(0, MAX_COMMANDS)
    .map((c) => `${exitOf(c.ok)}: ${line(c.command, MAX_COMMAND)}`);
  if (report.commands.length > MAX_COMMANDS) commands.push(`${CUT} ${report.commands.length - MAX_COMMANDS} more.`);

  const parts = [
    reason === null
      ? 'The smoke run passed: the prepare script and the check ran in the container of the repository.'
      : `**The smoke run did not pass.** ${line(reason, MAX_DETAIL)}`,
    [
      'Before the merge:',
      '- [ ] Read each line of `check.sh` and `prepare.sh`. They run on the runners after the merge, and `prepare` can get the project secrets.',
      '- [ ] Do the open problems.',
      '- [ ] After the merge, click **Check environment** on the default branch.',
    ].join('\n'),
    ...notes('Open problems', report.problems),
    ...notes('Decisions for a person', report.decisions),
    '## Rounds',
    ...report.rounds.flatMap(round),
    '## Commands of the agent',
    commands.length ? block(commands.join('\n'), MAX_BODY / 4) : 'None.',
  ];
  let body = '';
  for (const part of parts) {
    if (body.length + part.length > MAX_BODY) return `${body}${CUT} The report is too long for this PR.\n`;
    body += `${part}\n\n`;
  }
  return body;
}
