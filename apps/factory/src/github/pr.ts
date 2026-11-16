import type { Finding } from '@ai-factory/shared';

export interface PrBodyInput {
  issueNumber: number;
  /**
   * The issue in the main repository, for example "owner/main#12", for a PR in a "with" repository.
   * This PR does not close the issue. The PR of the main repository closes it.
   */
  partOf?: string;
  /** The PRs of the same task in the "with" repositories. */
  related?: { repo: string; number: number; url: string }[];
  taskUrl: string;
  draft: boolean;
  /**
   * The summaries of the successful code runs, oldest first. The first one describes the change and lists
   * the differences from the spec. The next ones are the fix rounds.
   */
  codeSummaries: { round: number; summary: string }[];
  findings: Finding[];
  /** The approved spec file in the task branch. */
  spec: { version: number; path: string; url: string | null; historyUrl: string } | null;
  /** The instructions of a person after "Continue". They are differences from the spec. */
  instructions: string[];
  commits: { sha: string; subject: string }[];
  /** The evidence of the last code run and of the QA run of the same round, for example a table of sandbox checks. */
  evidence?: { title: string; text: string }[];
}

/** The evidence for the PR: the last successful code run with evidence, and the QA run of its round. */
export function prEvidence(
  runs: { role: string; round: number; state: string; evidence: string | null }[],
): { title: string; text: string }[] {
  const ok = runs.filter((r) => r.state === 'succeeded' && r.evidence?.trim());
  const code = ok.filter((r) => r.role === 'code').at(-1);
  if (!code) return [];
  const qa = ok.filter((r) => r.role === 'qa' && r.round === code.round).at(-1);
  return [
    { title: `Developer, round ${code.round}`, text: code.evidence!.trim() },
    ...(qa ? [{ title: `QA, round ${qa.round}`, text: qa.evidence!.trim() }] : []),
  ];
}

function findingLine(f: Finding): string {
  const where = f.file ? ` (\`${f.file}${f.line ? `:${f.line}` : ''}\`)` : '';
  const detail = f.detail ? ` ${f.detail.replace(/\s+/g, ' ').trim()}` : '';
  return `- **${f.severity}**, ${f.source}: ${f.title}${where}.${detail}`;
}

/** The PR description. The reviewer opens the task page and the spec history from the link. */
export function prBody(p: PrBodyInput): string {
  const blocking = p.findings.filter((f) => f.severity === 'blocking');
  const notes = p.findings.filter((f) => f.severity !== 'blocking');
  const parts: string[] = [];

  parts.push(
    p.partOf ? `Part of ${p.partOf}. The PR of the main repository closes the issue.` : `Closes #${p.issueNumber}.`,
  );
  parts.push(`Task page: ${p.taskUrl}`);
  if (p.draft) {
    parts.push(
      '> [!WARNING]\n' +
        '> The review round limit is reached. The PR is a draft. A person must decide about the open findings.',
    );
  }
  if (p.spec) {
    const file = p.spec.url ? `[\`${p.spec.path}\`](${p.spec.url})` : `\`${p.spec.path}\``;
    parts.push(`Approved spec: ${file} (version ${p.spec.version}). History and comments: ${p.spec.historyUrl}`);
  }
  if (p.related?.length) {
    parts.push(`## Related pull requests\n\n${p.related.map((r) => `- ${r.repo}#${r.number}: ${r.url}`).join('\n')}`);
  }
  const [main, ...fixes] = p.codeSummaries.filter((c) => c.summary.trim());
  if (main) parts.push(`## Summary\n\n${main.summary}`);
  if (fixes.length) {
    parts.push(
      `## Fix rounds\n\n${fixes.map((c) => `- Round ${c.round}: ${c.summary.replace(/\s+/g, ' ').trim()}`).join('\n')}`,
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
    parts.push(`## Commits\n\n${p.commits.map((c) => `- ${c.sha.slice(0, 7)} ${c.subject}`).join('\n')}`);
  }
  parts.push('---\nOpened by AI Factory.');
  return parts.join('\n\n');
}
