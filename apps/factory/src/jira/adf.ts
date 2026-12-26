import { escapeName } from '../attachments/issue-attachments';
import { markdownToAdf as libraryMarkdownToAdf } from 'marklassian';
import { JIRA_MEDIA_SCHEME } from '../tracker/tracker';

interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}

export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function applyMarks(text: string, marks: AdfMark[] = []): string {
  const has = (t: string) => marks.some((m) => m.type === t);
  let out = text;
  if (has('code')) out = `\`${out}\``;
  if (has('em')) out = `*${out}*`;
  if (has('strong')) out = `**${out}**`;
  const link = marks.find((m) => m.type === 'link');
  if (link) out = `[${out}](${str(link.attrs?.href)})`;
  return out;
}

function mediaImage(attrs: Record<string, unknown>): string {
  const external = attrs.type === 'external';
  const target = external
    ? str(attrs.url).replace(/[\s()<>\\]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`)
    : encodeURIComponent(str(attrs.id));
  if (!target) return '';
  const alt = escapeName(str(attrs.alt));
  return `![${alt}](${external ? '' : JIRA_MEDIA_SCHEME}${target})`;
}

function inline(nodes: AdfNode[] = []): string {
  return nodes.map(inlineNode).join('');
}

function inlineNode(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return applyMarks(node.text ?? '', node.marks);
    case 'hardBreak':
      return '\\\n';
    case 'mention':
      return `@${str(node.attrs?.text).replace(/^@/, '')}`;
    case 'emoji':
      return str(node.attrs?.text) || str(node.attrs?.shortName);
    case 'inlineCard':
      return str(node.attrs?.url);
    case 'media':
    case 'mediaInline':
      return mediaImage(node.attrs ?? {});
    default:
      return node.content ? inline(node.content) : (node.text ?? '');
  }
}

function blocks(nodes: AdfNode[] = []): string {
  return nodes
    .map(block)
    .filter((b) => b !== '')
    .join('\n\n');
}

function listLines(node: AdfNode): string {
  const ordered = node.type === 'orderedList';
  const start = typeof node.attrs?.order === 'number' ? node.attrs.order : 1;
  return (node.content ?? [])
    .map((item, i) => {
      const marker = ordered ? `${start + i}. ` : '- ';
      const body = (item.content ?? [])
        .map(block)
        .filter((b) => b !== '')
        .join('\n');
      const [first = '', ...rest] = body.split('\n');
      const pad = ' '.repeat(marker.length);
      return [marker + first, ...rest.map((l) => (l === '' ? l : pad + l))].join('\n');
    })
    .join('\n');
}

function block(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return inline(node.content);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `${'#'.repeat(level)} ${inline(node.content)}`;
    }
    case 'bulletList':
    case 'orderedList':
      return listLines(node);
    case 'codeBlock': {
      const text = (node.content ?? []).map((c) => c.text ?? '').join('');
      return `\`\`\`${str(node.attrs?.language)}\n${text}\n\`\`\``;
    }
    case 'blockquote':
      return blocks(node.content)
        .split('\n')
        .map((l) => (l === '' ? '>' : `> ${l}`))
        .join('\n');
    case 'rule':
      return '---';
    default:
      return node.content ? blocks(node.content) : inlineNode(node);
  }
}

export function adfToMarkdown(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return '';
  const node = doc as AdfNode;
  return (node.type === 'doc' ? blocks(node.content) : block(node)).trim();
}

const MARKER = '​';
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/;
const BLOCK_START = /^\s*([-*+]\s|\d+[.)]\s|#|>|\||`{3,}|~{3,})/;
const NO_BREAK_LINE = /^\s*(#|\||`{3,}|~{3,})/;
const QUOTE_PREFIX = /^(\s*>)+\s?/;
const SETEXT = /^\s*(=+|-+)\s*$/;
const HTML_OPEN = /<(?=[A-Za-z/!?])/g;

const isBlank = (l: string) => l.trim() === '';
const endsWithBreak = (l: string) => l.endsWith('\\') || l.endsWith('  ');
const withoutQuote = (l: string) => l.replace(QUOTE_PREFIX, '');
const continuesParagraph = (l: string) => {
  const text = withoutQuote(l);
  return !isBlank(text) && !BLOCK_START.test(text) && !SETEXT.test(text);
};
const canTakeBreak = (l: string) => {
  const text = withoutQuote(l);
  return !isBlank(text) && !NO_BREAK_LINE.test(text) && !SETEXT.test(text) && !endsWithBreak(text);
};

function prepareLines(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let fence: string | undefined;
  const outside = lines.map((line) => {
    const m = FENCE_LINE.exec(line);
    if (fence === undefined) {
      if (m) fence = m[1]?.[0];
      return !m;
    }
    if (m && m[1]?.[0] === fence) fence = undefined;
    return false;
  });
  return lines
    .map((line, i) => {
      if (!outside[i]) return line;
      const marked = line.replace(HTML_OPEN, `<${MARKER}`);
      const next = lines[i + 1];
      const breaks = next !== undefined && outside[i + 1] === true && canTakeBreak(marked) && continuesParagraph(next);
      return breaks ? `${marked}\\` : marked;
    })
    .join('\n');
}

function cleanNodes(nodes: AdfNode[]): AdfNode[] {
  return nodes
    .map((node): AdfNode => {
      const next = { ...node };
      if (typeof next.text === 'string') next.text = next.text.replaceAll(`<${MARKER}`, '<');
      if (next.content) next.content = cleanNodes(next.content);
      return next;
    })
    .filter((node) => !(node.type === 'text' && node.text === ''));
}

function plainParagraphs(markdown: string): AdfDoc {
  const content = markdown
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line): AdfNode => ({ type: 'paragraph', content: line === '' ? [] : [{ type: 'text', text: line }] }));
  return { type: 'doc', version: 1, content };
}

export function markdownToAdf(markdown: string): AdfDoc {
  try {
    // why: marklassian puts <adf> JSON in the document with no check and drops other HTML.
    const doc = libraryMarkdownToAdf(prepareLines(markdown)) as AdfDoc;
    return { ...doc, content: cleanNodes(doc.content) };
  } catch {
    return plainParagraphs(markdown);
  }
}
