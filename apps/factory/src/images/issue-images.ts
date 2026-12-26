import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';

export type ImageFailure =
  | 'not found'
  | 'download failed'
  | 'time limit'
  | 'host not permitted after a redirect'
  | 'type not permitted'
  | 'image too large'
  | 'total size limit'
  | 'too many images';

export interface FoundImage {
  source: string;
  alt: string;
  altText: string;
  start: number;
  end: number;
}

export interface ImageReplacement {
  image: FoundImage;
  result: { path: string } | { reason: ImageFailure };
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
const IMG_TAG = /<img(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const ATTRIBUTE = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of tag.slice('<img'.length, -1).matchAll(ATTRIBUTE))
    found.set((m[1] ?? '').toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
  return found;
}

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ');

export function findHtmlImages(html: string, offset = 0): FoundImage[] {
  const visible = html.replace(HTML_COMMENT, (c) => ' '.repeat(c.length));
  return [...visible.matchAll(IMG_TAG)].flatMap((m) => {
    const attrs = attributes(m[0]);
    const source = attrs.get('src')?.trim();
    if (!source) return [];
    const alt = oneLine(attrs.get('alt') ?? '');
    const start = offset + m.index;
    return [{ source, alt, altText: alt.replace(/[\\[\]]/g, '\\$&'), start, end: start + m[0].length }];
  });
}

function altSource(image: string): string {
  let depth = 0;
  for (let i = 1; i < image.length; i++) {
    if (image[i] === '\\') i++;
    else if (image[i] === '[') depth++;
    else if (image[i] === ']' && --depth === 0) return image.slice(2, i);
  }
  return '';
}

export function findImages(markdown: string): FoundImage[] {
  const tree = fromMarkdown(markdown);
  const bom = markdown.startsWith('\uFEFF') ? 1 : 0;
  const definitions = new Map<string, string>();
  const nodes: Nodes[] = [];
  const walk = (node: Nodes) => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    nodes.push(node);
    if ('children' in node) for (const child of node.children) walk(child);
  };
  walk(tree);
  return nodes.flatMap((node): FoundImage[] => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return [];
    const start = from + bom;
    const end = to + bom;
    if (node.type === 'html') return findHtmlImages(markdown.slice(start, end), start);
    if (node.type !== 'image' && node.type !== 'imageReference') return [];
    const source = node.type === 'image' ? node.url : definitions.get(node.identifier);
    if (!source) return [];
    const alt = oneLine(node.alt ?? '');
    return [{ source, alt, altText: altSource(markdown.slice(start, end)), start, end }];
  });
}

export function replaceImages(markdown: string, replacements: ImageReplacement[]): string {
  return [...replacements]
    .sort((a, b) => b.image.start - a.image.start)
    .reduce((text, { image, result }) => {
      const written =
        'path' in result
          ? `![${image.altText}](${result.path})`
          : `[Image not available: ${image.alt ? `${image.alt}: ` : ''}${result.reason}]`;
      return text.slice(0, image.start) + written + text.slice(image.end);
    }, markdown);
}
