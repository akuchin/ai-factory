import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';

export const NOT_PUBLIC = 'not public: GitHub gives this file only to a signed-in person, or it does not exist';

export type AttachmentFailure =
  | 'not found'
  | typeof NOT_PUBLIC
  | 'download failed'
  | 'time limit'
  | 'host not permitted after a redirect'
  | 'file too large'
  | 'total size limit'
  | 'too many attachments';

export type AttachmentKind = 'image' | 'link' | 'video';

export interface FoundAttachment {
  kind: AttachmentKind;
  source: string;
  alt: string;
  altText: string;
  start: number;
  end: number;
}

export type AttachmentResult =
  | { path: string; image: boolean; name?: string }
  | { reason: AttachmentFailure; name?: string };

export interface AttachmentReplacement {
  attachment: FoundAttachment;
  result: AttachmentResult;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
    if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? all;
    const hex = name[1] === 'x' || name[1] === 'X';
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const MEDIA_TAG = /<(img|video)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const BARE_URL =
  /https:\/\/github\.com\/user-attachments\/(?:assets\/[0-9a-f-]{36}(?![\w/-])|files\/\d+\/[^\s<>()[\]"'`]*[^\s<>()[\]"'`.,;:!?*_~])/gi;
const NAME_LIMIT = 200;

function attributes(tag: string, name: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of tag.slice(name.length + 1, -1).matchAll(ATTRIBUTE))
    found.set((m[1] ?? '').toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  return found;
}

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ');

export function escapeName(name: string, escapeChar = (char: string) => `\\${char}`): string {
  return [...oneLine(name)]
    .slice(0, NAME_LIMIT)
    .join('')
    .replace(/[\\`*_[\]<>()#!|~&]/g, escapeChar);
}

export function findHtmlMedia(html: string, offset = 0): FoundAttachment[] {
  const visible = html.replace(HTML_COMMENT, (c) => ' '.repeat(c.length));
  return [...visible.matchAll(MEDIA_TAG)].flatMap((m) => {
    const tag = (m[1] ?? '').toLowerCase();
    const attrs = attributes(m[0], tag);
    const source = attrs.get('src')?.trim();
    if (!source) return [];
    const alt = oneLine(attrs.get('alt') ?? '');
    const start = offset + m.index;
    const kind: AttachmentKind = tag === 'img' ? 'image' : 'video';
    return [{ kind, source, alt, altText: alt.replace(/[\\[\]]/g, '\\$&'), start, end: start + m[0].length }];
  });
}

function bracketed(raw: string): string {
  const open = raw.indexOf('[');
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < raw.length; i++) {
    if (raw[i] === '\\') i++;
    else if (raw[i] === '[') depth++;
    else if (raw[i] === ']' && --depth === 0) return raw.slice(open + 1, i);
  }
  return '';
}

const plainText = (node: Nodes): string => {
  if ('value' in node) return node.value;
  if ('alt' in node) return node.alt ?? '';
  return 'children' in node ? node.children.map(plainText).join('') : '';
};

export function findAttachments(markdown: string): FoundAttachment[] {
  const tree = fromMarkdown(markdown);
  const bom = markdown.startsWith('\uFEFF') ? 1 : 0;
  const definitions = new Map<string, string>();
  const nodes: { node: Nodes; inLink: boolean }[] = [];
  const walk = (node: Nodes, inLink: boolean) => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    nodes.push({ node, inLink });
    const link = inLink || node.type === 'link' || node.type === 'linkReference';
    if ('children' in node) for (const child of node.children) walk(child, link);
  };
  walk(tree, false);
  return nodes.flatMap(({ node, inLink }): FoundAttachment[] => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return [];
    const start = from + bom;
    const end = to + bom;
    const raw = markdown.slice(start, end);
    if (node.type === 'html') return findHtmlMedia(raw, start);
    if (node.type === 'text') {
      if (inLink) return [];
      return [...raw.matchAll(BARE_URL)].map((m) => ({
        kind: 'link' as const,
        source: m[0],
        alt: '',
        altText: '',
        start: start + m.index,
        end: start + m.index + m[0].length,
      }));
    }
    const image = node.type === 'image' || node.type === 'imageReference';
    if (!image && node.type !== 'link' && node.type !== 'linkReference') return [];
    const source = 'url' in node ? node.url : definitions.get(node.identifier);
    if (!source) return [];
    return [
      { kind: image ? 'image' : 'link', source, alt: oneLine(plainText(node)), altText: bracketed(raw), start, end },
    ];
  });
}

export function outermostRemoved(found: FoundAttachment[]): FoundAttachment[] {
  return found.filter((a) => a.kind !== 'link' || !found.some((b) => b !== a && b.start >= a.start && b.end <= a.end));
}

export function unavailableMark(name: string, reason: AttachmentFailure): string {
  return `[Attachment not available: ${name}: ${reason}]`;
}

function written({ attachment, result }: AttachmentReplacement): string {
  const { kind, source, alt, altText } = attachment;
  const own = alt && alt !== source;
  const fallback = result.name ?? (kind === 'image' ? 'image' : 'video');
  if ('reason' in result) return unavailableMark(escapeName(own ? alt : fallback), result.reason);
  if (kind === 'image' && result.image) return `![${altText}](${result.path})`;
  const text = own && altText ? altText : escapeName(result.name ?? 'video');
  return `[${text}](${result.path})`;
}

export function replaceAttachments(markdown: string, replacements: AttachmentReplacement[]): string {
  return [...replacements]
    .sort((a, b) => b.attachment.start - a.attachment.start)
    .reduce((text, r) => text.slice(0, r.attachment.start) + written(r) + text.slice(r.attachment.end), markdown);
}
