import type { Finding } from '@ai-factory/shared';

export interface PrBodyInput {
  issueNumber: number;
  taskUrl: string;
  draft: boolean;
  /** The summary of the last code run. It lists the differences from the spec. */
  codeSummary: string | null;
  findings: Finding[];
  spec: { version: number; content: string } | null;
  commits: { sha: string; subject: string }[];
}

const MAX_SPEC = 40_000;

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

  parts.push(`Closes #${p.issueNumber}.`);
  parts.push(`Task page: ${p.taskUrl}`);
  if (p.draft) {
    parts.push('> [!WARNING]\n> The review round limit is reached. The PR is a draft. A person must decide about the open findings.');
  }
  if (p.codeSummary) parts.push(`## Summary\n\n${p.codeSummary}`);
  if (p.draft && blocking.length) parts.push(`## Open findings\n\n${blocking.map(findingLine).join('\n')}`);
  if (notes.length) parts.push(`## Review notes\n\n${notes.map(findingLine).join('\n')}`);
  if (p.commits.length) {
    parts.push(`## Commits\n\n${p.commits.map((c) => `- ${c.sha.slice(0, 7)} ${c.subject}`).join('\n')}`);
  }
  if (p.spec) {
    const content = p.spec.content.length > MAX_SPEC ? `${p.spec.content.slice(0, MAX_SPEC)}\n\n… (cut, see the task page)` : p.spec.content;
    parts.push(`<details>\n<summary>Spec, version ${p.spec.version}</summary>\n\n${content}\n\n</details>`);
  }
  parts.push('---\nOpened by AI Factory.');
  return parts.join('\n\n');
}
