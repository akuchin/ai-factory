import type { IssueRef } from './task';

export interface CommitMessage {
  pattern: string;
  prefix: string;
}

export interface CompiledPattern {
  source: string;
  flags: string;
}

const INLINE_IGNORE_CASE = '(?i)';

export function compilePattern(source: string): CompiledPattern {
  const cleaned = source.split(INLINE_IGNORE_CASE).join('');
  return { source: cleaned, flags: cleaned.length === source.length ? '' : 'i' };
}

export function patternRegExp(source: string): RegExp {
  const { source: s, flags } = compilePattern(source);
  return new RegExp(s, flags);
}

export function patternGroups(source: string): number {
  const { source: s, flags } = compilePattern(source);
  const match = new RegExp(`${s}|`, flags).exec('');
  return (match?.length ?? 1) - 1;
}

export function withPrefix(message: string, commit: CommitMessage | null | undefined): string {
  if (!commit) return message;
  const newline = message.indexOf('\n');
  const first = newline === -1 ? message : message.slice(0, newline);
  if (patternRegExp(commit.pattern).test(first)) return message;
  return `${commit.prefix} ${message}`;
}

export function matchesPattern(subject: string, pattern: string): boolean {
  return patternRegExp(pattern).test(subject);
}

export function taskPrefix(issue: Pick<IssueRef, 'tracker' | 'key' | 'title'>, pattern: string): string | null {
  const re = patternRegExp(pattern);
  if (issue.tracker === 'jira') return re.test(issue.key) ? issue.key : null;
  return re.exec(issue.title)?.[1] || null;
}
