import { posix } from 'node:path';
import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { escapeName, findAttachments, type FoundAttachment } from './issue-attachments';
import { SCREENSHOT_FILE } from '../files/screenshot-files';

export type ScreenshotReason =
  | 'screenshots are off'
  | 'path not permitted'
  | 'not found'
  | 'wrong type'
  | 'file too large'
  | 'too many screenshots'
  | 'cannot be saved'
  | 'upload failed'
  | 'time limit'
  | 'no longer stored';

export const screenshotMark = (name: string, reason: ScreenshotReason) =>
  `[Screenshot not available: ${name}: ${reason}]`;

export const SCREENSHOT_MARK = /\[Screenshot not available: (?:\\.|[^\\\]\n])*\]/g;

const STORED_PREFIX = 'screenshots/';

export const storedSource = (file: string) => `${STORED_PREFIX}${file}`;

export function storedFile(source: string): string | null {
  const file = source.startsWith(STORED_PREFIX) ? source.slice(STORED_PREFIX.length) : '';
  return SCREENSHOT_FILE.test(file) ? file : null;
}

export function localPath(source: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(source)) return null;
  let path = source;
  try {
    path = decodeURIComponent(source);
  } catch {}
  return posix.normalize(path.replace(/^\/work\/out\//, ''));
}

export const inScreenshots = (path: string | null) => path?.startsWith(STORED_PREFIX) ?? false;

export function screenshotName(
  a: Pick<FoundAttachment, 'alt' | 'source'>,
  redact = (t: string) => t,
  escapeChar?: (char: string) => string,
): string {
  return escapeName(redact(a.alt || posix.basename(localPath(a.source) ?? a.source)), escapeChar);
}

const entity = (char: string) => `&#${char.charCodeAt(0)};`;

const isTag = (markdown: string, a: FoundAttachment) => markdown[a.start] === '<';

export function writtenImage(markdown: string, a: FoundAttachment, source: string, redact = (t: string) => t): string {
  if (!isTag(markdown, a)) return `![${a.altText}](${source})`;
  const attribute = (value: string) => value.replace(/[&<>"]/g, entity);
  return `<img src="${attribute(source)}" alt="${attribute(redact(a.alt))}">`;
}

export function writtenMark(
  markdown: string,
  a: FoundAttachment,
  reason: ScreenshotReason,
  redact?: (text: string) => string,
): string {
  return screenshotMark(screenshotName(a, redact, isTag(markdown, a) ? entity : undefined), reason);
}

const contains = (outer: FoundAttachment, inner: FoundAttachment) =>
  outer !== inner && inner.start >= outer.start && inner.end <= outer.end;

export function replaceImages(
  markdown: string,
  found: FoundAttachment[],
  image: (a: FoundAttachment) => string | null,
  link: (a: FoundAttachment) => string | null,
): string {
  const images = found.filter((a) => a.kind === 'image');
  const links = found.filter((a) => a.kind === 'link');
  const edits: { start: number; end: number; text: string }[] = [];
  const covered = new Set<FoundAttachment>();
  for (const l of links) {
    const inner = images.filter((i) => contains(l, i));
    if (inner.length) {
      if (localPath(l.source) === null) continue;
      for (const i of inner) covered.add(i);
      const text = inner.map((i) => image(i) ?? markdown.slice(i.start, i.end)).join(' ');
      edits.push({ start: l.start, end: l.end, text });
    } else {
      const text = link(l);
      if (text !== null) edits.push({ start: l.start, end: l.end, text });
    }
  }
  for (const i of images) {
    const text = covered.has(i) ? null : image(i);
    if (text !== null) edits.push({ start: i.start, end: i.end, text });
  }
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), markdown);
}

export function withoutLocalDefinitions(markdown: string): string {
  const ranges: [number, number][] = [];
  const walk = (node: Nodes) => {
    const { start, end } = node.position ?? {};
    if (node.type === 'definition' && inScreenshots(localPath(node.url))) {
      if (start?.offset !== undefined && end?.offset !== undefined) ranges.push([start.offset, end.offset]);
    }
    if ('children' in node) for (const child of node.children) walk(child);
  };
  walk(fromMarkdown(markdown));
  return ranges.reverse().reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), markdown);
}

export function referencesIn(markdown: string): FoundAttachment[] {
  return findAttachments(markdown)
    .filter((a) => a.kind !== 'video')
    .sort((a, b) => a.start - b.start);
}

export type StoredResult = { url: string } | { reason: ScreenshotReason };

export const storedFiles = (markdown: string): string[] => [
  ...new Set(referencesIn(markdown).flatMap((a) => storedFile(a.source) ?? [])),
];

export function withResults(
  markdown: string,
  results: Map<string, StoredResult>,
  redact?: (text: string) => string,
  tags: 'keep' | 'as Markdown' = 'keep',
): string {
  const resultOf = (a: FoundAttachment) => results.get(storedFile(a.source) ?? '');
  const replaced = replaceImages(
    markdown,
    referencesIn(markdown),
    (a) => {
      const r = resultOf(a);
      if (!r) return null;
      if (!('url' in r)) return writtenMark(markdown, a, r.reason, redact);
      return tags === 'keep' ? writtenImage(markdown, a, r.url, redact) : `![${a.altText}](${r.url})`;
    },
    (a) => {
      const r = resultOf(a);
      if (!r) return null;
      return 'url' in r ? `[${a.altText}](${r.url})` : a.altText;
    },
  );
  return withoutLocalDefinitions(replaced);
}
