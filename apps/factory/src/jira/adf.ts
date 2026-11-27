export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface AdfNode {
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

const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*(-{3,}|\*{3,})\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;
const LINK = /^\[([^\]]*)\]\(([^)\s]+)\)/;

const isBlank = (l: string) => l.trim() === '';
const indentOf = (l: string) => l.length - l.trimStart().length;
const startsBlock = (l: string) => FENCE.test(l) || HEADING.test(l) || ITEM.test(l) || QUOTE.test(l) || RULE.test(l);

function textNode(text: string, marks: AdfMark[]): AdfNode[] {
  if (text === '') return [];
  return [{ type: 'text', text, ...(marks.length ? { marks } : {}) }];
}

function closing(text: string, from: number, token: string): number {
  let i = from;
  while (i < text.length) {
    const at = text.indexOf(token, i);
    if (at < 0) return -1;
    if (at > from) return at;
    i = at + token.length;
  }
  return -1;
}

function parseInline(text: string, marks: AdfMark[] = []): AdfNode[] {
  const out: AdfNode[] = [];
  let plain = '';
  const flush = () => {
    out.push(...textNode(plain, marks));
    plain = '';
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    const ch = text[i] ?? '';
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push(...textNode(text.slice(i + 1, end), [...marks.filter((m) => m.type === 'link'), { type: 'code' }]));
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      const m = LINK.exec(rest);
      if (m) {
        flush();
        out.push(...parseInline(m[1] ?? '', [...marks, { type: 'link', attrs: { href: m[2] ?? '' } }]));
        i += m[0].length;
        continue;
      }
    }
    if (ch === '\\' && text[i + 1] === '\n') {
      flush();
      out.push({ type: 'hardBreak' });
      i += 2;
      continue;
    }
    if (ch === '*' || (ch === '_' && !/[A-Za-z0-9]/.test(text[i - 1] ?? ''))) {
      const token = ch === '*' ? (/^\*{1,3}/.exec(rest)?.[0] ?? ch) : ch;
      const end = closing(text, i + token.length, token);
      const inner = end < 0 ? '' : text.slice(i + token.length, end);
      if (
        end > 0 &&
        inner.trim() === inner &&
        inner !== '' &&
        !(ch === '_' && /[A-Za-z0-9]/.test(text[end + 1] ?? ''))
      ) {
        flush();
        const added: AdfMark[] =
          token === '***' ? [{ type: 'strong' }, { type: 'em' }] : [{ type: token.length === 2 ? 'strong' : 'em' }];
        out.push(...parseInline(inner, [...marks, ...added]));
        i = end + token.length;
        continue;
      }
    }
    plain += ch;
    i += 1;
  }
  flush();
  return out;
}

function parseParagraph(lines: string[]): AdfNode {
  const content: AdfNode[] = [];
  lines.forEach((line, i) => {
    const text = line.trim().replace(/\\$/, '');
    if (i > 0) content.push({ type: 'hardBreak' });
    content.push(...parseInline(text));
  });
  return { type: 'paragraph', content };
}

function continuesItem(lines: string[], i: number, base: number): boolean {
  const line = lines[i] ?? '';
  if (!isBlank(line)) return indentOf(line) > base;
  const next = lines[i + 1];
  return next !== undefined && !isBlank(next) && indentOf(next) > base;
}

function parseList(lines: string[], from: number): { node: AdfNode; next: number } {
  const first = ITEM.exec(lines[from] ?? '');
  const base = (first?.[1] ?? '').length;
  const ordered = /^\d/.test(first?.[2] ?? '');
  const items: AdfNode[] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i] ?? '');
    if (!m || (m[1] ?? '').length !== base || /^\d/.test(m[2] ?? '') !== ordered) break;
    const width = (m[2] ?? '').length + 1;
    const body: string[] = [];
    i += 1;
    while (i < lines.length) {
      const line = lines[i] ?? '';
      if (!continuesItem(lines, i, base)) break;
      body.push(line.slice(Math.min(indentOf(line), base + width)));
      i += 1;
    }
    items.push({
      type: 'listItem',
      content: [parseParagraph([m[3] ?? '']), ...parseBlocks(body)],
    });
  }
  const start = Number.parseInt(first?.[2] ?? '1', 10);
  const attrs = ordered && start !== 1 ? { attrs: { order: start } } : {};
  return { node: { type: ordered ? 'orderedList' : 'bulletList', ...attrs, content: items }, next: i };
}

function parseBlocks(lines: string[]): AdfNode[] {
  const out: AdfNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const fence = FENCE.exec(line);
    const heading = HEADING.exec(line);
    if (isBlank(line)) {
      i += 1;
    } else if (fence) {
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? '')) code.push(lines[i++] ?? '');
      i += 1;
      const language = fence[1] ?? '';
      out.push({
        type: 'codeBlock',
        ...(language ? { attrs: { language } } : {}),
        content: textNode(code.join('\n'), []),
      });
    } else if (heading) {
      out.push({
        type: 'heading',
        attrs: { level: (heading[1] ?? '#').length },
        content: parseInline(heading[2] ?? ''),
      });
      i += 1;
    } else if (RULE.test(line)) {
      out.push({ type: 'rule' });
      i += 1;
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] ?? '')) quoted.push(QUOTE.exec(lines[i++] ?? '')?.[1] ?? '');
      out.push({ type: 'blockquote', content: parseBlocks(quoted) });
    } else if (ITEM.test(line)) {
      const { node, next } = parseList(lines, i);
      out.push(node);
      i = next;
    } else {
      const para: string[] = [];
      while (i < lines.length && !isBlank(lines[i] ?? '') && (para.length === 0 || !startsBlock(lines[i] ?? ''))) {
        para.push(lines[i++] ?? '');
      }
      out.push(parseParagraph(para));
    }
  }
  return out;
}

export function markdownToAdf(markdown: string): AdfDoc {
  return { type: 'doc', version: 1, content: parseBlocks(markdown.replace(/\r\n?/g, '\n').split('\n')) };
}
