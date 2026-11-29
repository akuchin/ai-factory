import { isDeepStrictEqual } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { Document, isMap, isSeq, parse, parseDocument, stringify, type YAMLMap, type YAMLSeq } from 'yaml';
import { resolvedRepositoryItems } from '../config';

export type RepositoryOp = 'add' | 'replace' | 'remove';
export type EditResult = { text: string; names: string[] } | { error: string };

const TO_STRING = { lineWidth: 0 } as const;

const sameRepo = (a: unknown, b: unknown) =>
  typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function repositoriesSeq(doc: Document.Parsed): YAMLSeq | null {
  const seq = doc.get('repositories', true);
  return isSeq(seq) ? seq : null;
}

function indexOfRepo(seq: YAMLSeq | null, repo: string): number {
  return (seq?.items ?? []).findIndex((n) => isMap(n) && sameRepo((n as YAMLMap).get('repo'), repo));
}

export function lineDiff(oldText: string, newText: string): string {
  return createTwoFilesPatch('factory.yaml', 'factory.yaml', oldText, newText, 'current', 'new');
}

function validate(doc: Document.Parsed, op: RepositoryOp, names: string[]): string | null {
  if (doc.errors.length > 0) return `The file is not YAML: ${doc.errors[0]?.message}`;
  if (doc.contents !== null && !isMap(doc.contents)) return 'The file must be a map of settings.';
  const seq = repositoriesSeq(doc);
  const problems = names.flatMap((name) => {
    const exists = indexOfRepo(seq, name) >= 0;
    if (op === 'add' && exists) return [`${name} is in the file already.`];
    return op !== 'add' && !exists ? [`${name} is not in the file.`] : [];
  });
  return problems.length > 0 ? problems.join(' ') : null;
}

function editWithTree(doc: Document.Parsed, op: RepositoryOp, item: unknown, name: string): string {
  let seq = repositoriesSeq(doc);
  if (!seq) {
    seq = doc.createNode([]) as YAMLSeq;
    doc.set('repositories', seq);
  }
  const index = indexOfRepo(seq, name);
  if (op === 'add') seq.items.push(doc.createNode(item));
  else if (op === 'remove') {
    seq.items.splice(index, 1);
    if (index === 0) seq.commentBefore = undefined;
  } else {
    const old = seq.items[index] as YAMLMap;
    const next = doc.createNode(item) as YAMLMap;
    next.commentBefore = old.commentBefore;
    next.spaceBefore = old.spaceBefore;
    seq.items[index] = next;
  }
  return doc.toString(TO_STRING);
}

const lineStartOf = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;

function removalStart(text: string, itemLineStart: number): number {
  let start = itemLineStart;
  for (;;) {
    const prev = lineStartOf(text, start - 1);
    if (
      start === 0 ||
      !text
        .slice(prev, start - 1)
        .trim()
        .startsWith('#')
    )
      break;
    start = prev;
  }
  return start;
}

function editByText(text: string, seq: YAMLSeq, op: RepositoryOp, item: unknown, name: string): string {
  const index = indexOfRepo(seq, name);
  const at = (n: number) => (seq.items[n] as YAMLMap).range as [number, number, number];
  const indented = (value: unknown, column: number) =>
    stringify(value, TO_STRING)
      .trimEnd()
      .split('\n')
      .join(`\n${' '.repeat(column)}`);
  if (op === 'add') {
    const last = at(seq.items.length - 1);
    const column = last[0] - lineStartOf(text, last[0]);
    const end = seq.range?.[2] ?? last[2];
    const head = end > 0 && text[end - 1] !== '\n' ? '\n' : '';
    return `${text.slice(0, end)}${head}${' '.repeat(column - 2)}- ${indented(item, column)}\n${text.slice(end)}`;
  }
  const [start, , end] = at(index);
  const lineStart = lineStartOf(text, start);
  if (op === 'replace') return `${text.slice(0, start)}${indented(item, start - lineStart)}\n${text.slice(end)}`;
  let from = removalStart(text, lineStart);
  if (text[from - 1] === '\n' && text[from - 2] === '\n' && text[end] === '\n') from -= 1;
  return text.slice(0, from) + text.slice(end);
}

function editOne(text: string, op: RepositoryOp, item: unknown, name: string): string {
  const doc = parseDocument(text);
  const seq = repositoriesSeq(doc);
  const blocks = seq !== null && !seq.flow && seq.items.length > (op === 'remove' ? 1 : 0);
  const spliceable = blocks && seq.items.every((n) => isMap(n) && n.range);
  return spliceable ? editByText(text, seq, op, item, name) : editWithTree(doc, op, item, name);
}

export function editRepositories(text: string, op: RepositoryOp, items: unknown[]): EditResult {
  const names = items.map((i) => (typeof i === 'string' ? i : String(asRecord(i)?.repo)));
  const problem = validate(parseDocument(text), op, names);
  if (problem) return { error: problem };
  const edited = items.reduce<string>((current, item, n) => editOne(current, op, item, names[n] as string), text);
  return { text: edited, names };
}

export function repositoryItems(text: string): Record<string, unknown>[] {
  const list = asRecord(parse(text))?.repositories;
  return Array.isArray(list)
    ? list.flatMap((i) => {
        const m = asRecord(i);
        return m ? [m] : [];
      })
    : [];
}

function selected<T>(all: T[], repoOf: (item: T) => unknown, repos: string[] | undefined): T[] | { error: string } {
  if (!repos) return all;
  const missing = repos.filter((name) => !all.some((i) => sameRepo(repoOf(i), name)));
  if (missing.length > 0) return { error: `${missing.join(', ')} is not in the file.` };
  return all.filter((i) => repos.some((name) => sameRepo(repoOf(i), name)));
}

export function exportWritten(text: string, repos?: string[]): { text: string } | { error: string } {
  const seq = repositoriesSeq(parseDocument(text));
  const picked = selected(seq?.items ?? [], (n) => (isMap(n) ? n.get('repo') : undefined), repos);
  if ('error' in picked) return picked;
  const doc = new Document({ repositories: [] });
  const out = doc.get('repositories', true) as YAMLSeq;
  const clones = picked.map((n) => (n as YAMLMap).clone());
  const first = seq?.items[0];
  if (seq?.commentBefore && clones[0] && picked[0] === first) clones[0].commentBefore = seq.commentBefore;
  out.items.push(...clones);
  return { text: doc.toString(TO_STRING) };
}

export function exportResolved(text: string, repos?: string[]): { text: string } | { error: string } {
  const picked = selected(resolvedRepositoryItems(text), (i) => asRecord(i)?.repo, repos);
  if ('error' in picked) return picked;
  return { text: stringify({ repositories: picked }, TO_STRING) };
}

export interface CandidateResult {
  errors: { key: string; message: string }[];
  missingEnv: string[];
}

export type ImportRow = {
  repo: string;
  state: 'identical' | 'changed' | 'new' | 'error';
  diff?: string;
  errors?: { key: string; message: string }[];
  missingEnv?: string[];
};

function importedItems(importText: string): unknown[] | { error: string } {
  let data: unknown;
  try {
    data = parse(importText);
  } catch (err) {
    return { error: `The text is not YAML: ${(err as Error).message}` };
  }
  const map = asRecord(data);
  if (!map) return { error: 'The text must be a map with a list "repositories", or one repository.' };
  if ('repositories' in map) {
    return Array.isArray(map.repositories) ? map.repositories : { error: '"repositories" must be a list.' };
  }
  return 'repo' in map ? [map] : { error: 'The text must be a map with a list "repositories", or one repository.' };
}

export function importRows(
  text: string,
  importText: string,
  check: (candidateText: string) => CandidateResult,
  baseMissingEnv: string[],
): { rows: ImportRow[] } | { error: string } {
  const items = importedItems(importText);
  if ('error' in items) return items;
  const current = repositoryItems(text);
  const seen = new Set<string>();
  const rows = items.map((item): ImportRow => {
    const map = asRecord(item);
    const repo = typeof map?.repo === 'string' ? map.repo : '';
    const fail = (message: string): ImportRow => ({
      repo,
      state: 'error',
      errors: [{ key: 'repo', message }],
    });
    if (!map) return fail('The item is not a map.');
    if (!repo) return fail('The item has no repo.');
    if (seen.has(repo.toLowerCase())) return fail(`${repo} is repeated in the text.`);
    seen.add(repo.toLowerCase());
    const old = current.find((c) => sameRepo(c.repo, repo));
    if (old && isDeepStrictEqual(old, map)) return { repo, state: 'identical' };
    const edited = editRepositories(text, old ? 'replace' : 'add', [map]);
    if ('error' in edited) return fail(edited.error);
    const result = check(edited.text);
    if (result.errors.length > 0) return { repo, state: 'error', errors: result.errors };
    const missingEnv = result.missingEnv.filter((n) => !baseMissingEnv.includes(n));
    if (!old) return { repo, state: 'new', missingEnv };
    return { repo, state: 'changed', diff: lineDiff(stringify(old, TO_STRING), stringify(map, TO_STRING)), missingEnv };
  });
  return { rows };
}
