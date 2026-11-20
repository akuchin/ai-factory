import {
  type Finding,
  type PrRoute,
  type PrRouteOverride,
  shortSha,
  type SpecAnswer,
  type SpecApprovalKind,
  type SpecQuestion,
  TRIAGE_KINDS,
  type TriageKind,
} from '@ai-factory/shared';

export interface PrSpecAnswer {
  version: number;
  question: string;
  answer: string;
  by: SpecAnswer['by'];
}

export interface PrBodyInput {
  issueNumber: number;
  /**
   * The issue in the main repository, for example "owner/main#12", for a PR in a "with" repository.
   * This PR does not close the issue. The PR of the main repository closes it.
   */
  partOf?: string;
  /** A story PR goes to the epic branch. The final PR of the epic closes the issue. */
  story?: { key: string; epicUrl: string };
  related?: { repo: string; number: number; url: string }[];
  taskUrl: string;
  draft: boolean;
  /**
   * The summaries of the successful code runs, oldest first. The first one describes the change and lists
   * the differences from the spec. The next ones are the fix rounds and the PR rounds.
   */
  codeSummaries: { round: number; prRound?: number; summary: string }[];
  findings: Finding[];
  spec: {
    version: number;
    /** null: the spec is not a file in the branch. */
    path: string | null;
    url: string | null;
    historyUrl: string;
    by?: SpecApprovalKind | null;
    userName?: string | null;
  } | null;
  /** The answers to the open questions of all spec versions. */
  answers?: PrSpecAnswer[];
  /** The instructions of a person after "Continue". They are differences from the spec. */
  instructions: string[];
  commits: { sha: string; subject: string }[];
  /** The last code run and the QA run of its round, for example a table of sandbox checks. */
  evidence?: { title: string; text: string }[];
}

export function specAnswers(
  versions: { version: number; questions: SpecQuestion[] | null; answers: SpecAnswer[] }[],
): PrSpecAnswer[] {
  return versions.flatMap((v) =>
    v.answers.flatMap((a) => {
      const q = v.questions?.find((x) => x.id === a.questionId);
      if (!q) return [];
      const answer = [a.choice !== null ? q.options[a.choice] : null, a.text].filter(Boolean).join('. ');
      return [{ version: v.version, question: q.question, answer, by: a.by }];
    }),
  );
}

export function prEvidence(
  runs: { role: string; round: number; prRound?: number; state: string; evidence: string | null }[],
): { title: string; text: string }[] {
  const ok = runs.filter((r) => r.state === 'succeeded' && r.evidence?.trim());
  const code = ok.filter((r) => r.role === 'code').at(-1);
  if (!code) return [];
  const qa = ok
    .filter((r) => r.role === 'qa' && r.round === code.round && (r.prRound ?? 0) === (code.prRound ?? 0))
    .at(-1);
  return [
    { title: `Developer, ${roundName(code)}`, text: code.evidence?.trim() ?? '' },
    ...(qa ? [{ title: `QA, ${roundName(qa)}`, text: qa.evidence?.trim() ?? '' }] : []),
  ];
}

function roundName(r: { round: number; prRound?: number }): string {
  return r.prRound ? `PR round ${r.prRound}, round ${r.round}` : `round ${r.round}`;
}

/** The comment on the PR after the push of a PR round. */
export function prRoundComment(p: {
  prRound: number;
  reviewers: string[];
  summaries: string[];
  replies: number;
  draft: boolean;
  taskUrl: string;
  /** null: a round with no triage, for example from before the triage. */
  triage?: { route: PrRoute; override: PrRouteOverride | null; counts: Record<TriageKind, number> } | null;
  /** The route "spec": the new spec version of the round. */
  specVersion?: number | null;
  /** The review texts that the triage answered. A review text has no thread, so the answer goes here. */
  answers?: { question: string; answer: string }[];
}): string {
  const who = p.reviewers.map((r) => `@${r}`).join(', ');
  const parts = [`AI Factory: PR round ${p.prRound} is done. It answers the "Request changes" review of ${who}.`];
  const answers = p.answers ?? [];
  if (answers.length) {
    parts.push('### Answers');
    for (const a of answers) parts.push(`${quote(a.question)}\n\n${a.answer.trim()}`);
  }
  const summary = p.summaries.filter((x) => x.trim());
  if (summary.length) {
    if (answers.length) parts.push('### Changes');
    parts.push(summary.map((x) => `- ${x.replace(/\s+/g, ' ').trim()}`).join('\n'));
  }
  if (p.draft) parts.push('The review round limit is reached. Open findings remain: see the PR description.');
  const facts = [
    ...(p.triage ? [triageLine(p.triage, p.specVersion ?? null)] : []),
    ...(p.replies ? [`The factory answered ${p.replies} review threads.`] : []),
    `Task page: ${p.taskUrl}`,
  ];
  parts.push(`---\n${facts.join('\n')}`);
  return parts.join('\n\n');
}

/** The override line is for the factory, not a part of the question. */
function quote(text: string): string {
  const clean = text
    .split('\n')
    .filter((l) => !/^\s*factory:\s*(spec|code)\s*$/i.test(l))
    .join('\n')
    .trim();
  const cut = clean.length > QUOTE_MAX ? `${clean.slice(0, QUOTE_MAX)}…` : clean;
  return cut
    .split('\n')
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
}

const QUOTE_MAX = 600;

const ROUTE_TEXT: Record<PrRoute, string> = {
  spec: 'a new spec version, then a change of the code',
  code: 'a change of the code, with no spec change',
  reply: 'only replies, with no change of the code',
};

const KIND_TEXT: Record<TriageKind, string> = { code: 'code', test: 'test', spec: 'spec', no_change: 'no change' };

function triageLine(
  t: { route: PrRoute; override: PrRouteOverride | null; counts: Record<TriageKind, number> },
  specVersion: number | null,
): string {
  const counts = TRIAGE_KINDS.filter((k) => t.counts[k] > 0).map((k) => `${KIND_TEXT[k]}: ${t.counts[k]}`);
  const why = t.override ? ` The reviewer selected it with "factory: ${t.override}".` : '';
  const spec = t.route === 'spec' && specVersion !== null ? ` The approved spec is now v${specVersion}.` : '';
  return `Triage: ${counts.join(', ') || 'no remarks'}. Route: ${ROUTE_TEXT[t.route]}.${why}${spec}`;
}

function findingLine(f: Finding): string {
  const where = f.file ? ` (\`${f.file}${f.line ? `:${f.line}` : ''}\`)` : '';
  const detail = f.detail ? ` ${f.detail.replace(/\s+/g, ' ').trim()}` : '';
  return `- **${f.severity}**, ${f.source}: ${f.title}${where}.${detail}`;
}

const APPROVAL_TEXT: Record<SpecApprovalKind, string> = {
  person: ', approved by a person',
  auto: ', approved automatically',
  no_questions: ', approved automatically: no open questions',
  timeout: ', approved automatically after the timeout of the questions',
};

const escapeMarkdown = (text: string): string => text.replace(/\s+/g, ' ').replace(/[`*_[\]<>\\]/g, '\\$&');

export function prBody(p: PrBodyInput): string {
  const blocking = p.findings.filter((f) => f.severity === 'blocking');
  const notes = p.findings.filter((f) => f.severity !== 'blocking');
  const parts: string[] = [];

  if (p.story) {
    parts.push(
      `Story \`${p.story.key}\` of the epic #${p.issueNumber}. The final PR of the epic closes the issue. ` +
        `Epic page: ${p.story.epicUrl}`,
    );
  } else {
    parts.push(
      p.partOf ? `Part of ${p.partOf}. The PR of the main repository closes the issue.` : `Closes #${p.issueNumber}.`,
    );
  }
  parts.push(`Task page: ${p.taskUrl}`);
  if (p.draft) {
    parts.push(
      '> [!WARNING]\n' +
        '> The review round limit is reached. The PR is a draft. A person must decide about the open findings.',
    );
  }
  if (p.spec) {
    const file = p.spec.url ? `[\`${p.spec.path}\`](${p.spec.url})` : `\`${p.spec.path}\``;
    let how = p.spec.by ? APPROVAL_TEXT[p.spec.by] : '';
    if (p.spec.by === 'person' && p.spec.userName) how = `, approved by ${escapeMarkdown(p.spec.userName)}`;
    parts.push(
      p.spec.path === null
        ? `Approved spec: version ${p.spec.version}${how ? ` (${how.replace(/^, /, '')})` : ''}. Text, history and comments: ${p.spec.historyUrl}`
        : `Approved spec: ${file} (version ${p.spec.version}${how}). History and comments: ${p.spec.historyUrl}`,
    );
  }
  if (p.answers?.length) {
    const items = p.answers.map(
      (a) =>
        `- v${a.version}: ${a.question} → **${a.answer}**` +
        (a.by === 'default' ? ' (no answer in time: the recommended option)' : ''),
    );
    parts.push(`## Answers to the open questions\n\n${items.join('\n')}`);
  }
  if (p.related?.length) {
    parts.push(`## Related pull requests\n\n${p.related.map((r) => `- ${r.repo}#${r.number}: ${r.url}`).join('\n')}`);
  }
  const [main, ...fixes] = p.codeSummaries.filter((c) => c.summary.trim());
  if (main) parts.push(`## Summary\n\n${main.summary}`);
  if (fixes.length) {
    parts.push(
      `## Fix rounds\n\n${fixes.map((c) => `- ${capitalize(roundName(c))}: ${c.summary.replace(/\s+/g, ' ').trim()}`).join('\n')}`,
    );
  }
  if (p.instructions.length) {
    const items = p.instructions.map((t) => `- Instruction of a person: ${t.replace(/\s+/g, ' ').trim()}`).join('\n');
    parts.push(`## Differences from the spec\n\n${items}`);
  }
  if (p.evidence?.length) {
    parts.push(`## Evidence\n\n${p.evidence.map((e) => `### ${e.title}\n\n${e.text}`).join('\n\n')}`);
  }
  if (p.draft && blocking.length) parts.push(`## Open findings\n\n${blocking.map(findingLine).join('\n')}`);
  if (notes.length) parts.push(`## Review notes\n\n${notes.map(findingLine).join('\n')}`);
  if (p.commits.length) {
    parts.push(`## Commits\n\n${p.commits.map((c) => `- ${shortSha(c.sha)} ${c.subject}`).join('\n')}`);
  }
  parts.push('---\nOpened by AI Factory.');
  return parts.join('\n\n');
}

const capitalize = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
