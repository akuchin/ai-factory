import MarkdownIt from 'markdown-it';

export type SpecBlockKind = 'heading' | 'paragraph' | 'list_item' | 'table' | 'code' | 'mermaid' | 'quote' | 'html';

export interface SpecBlock {
  id: string;
  hash: string;
  kind: SpecBlockKind;
  text: string;
  startLine: number;
  endLine: number;
}

const md = new MarkdownIt();

export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function splitBlocks(markdown: string): SpecBlock[] {
  const lines = markdown.split('\n');
  const tokens = md.parse(markdown, {});
  const out: SpecBlock[] = [];
  const add = (kind: SpecBlockKind, map: [number, number] | null) => {
    if (!map) return;
    const text = lines.slice(map[0], map[1]).join('\n').replace(/\s+$/, '');
    if (!text) return;
    const hash = textHash(text);
    out.push({ id: `b${out.length}-${hash}`, hash, kind, text, startLine: map[0], endLine: map[1] });
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!t) break;
    if (t.level !== 0 && !(t.type === 'list_item_open' && t.level === 1)) continue;
    switch (t.type) {
      case 'heading_open':
        add('heading', t.map);
        break;
      case 'paragraph_open':
        add('paragraph', t.map);
        break;
      case 'fence':
        add(t.info.trim().split(/\s+/)[0] === 'mermaid' ? 'mermaid' : 'code', t.map);
        break;
      case 'code_block':
        add('code', t.map);
        break;
      case 'table_open':
        add('table', t.map);
        break;
      case 'blockquote_open':
        add('quote', t.map);
        break;
      case 'html_block':
        add('html', t.map);
        break;
      case 'list_item_open':
        if (t.level === 1) add('list_item', t.map);
        break;
    }
    if (t.nesting === 1 && t.level === 0 && t.type !== 'bullet_list_open' && t.type !== 'ordered_list_open') {
      let depth = 1;
      while (depth > 0 && i + 1 < tokens.length) {
        const n = tokens[++i];
        if (!n) break;
        depth += n.nesting;
      }
    }
  }
  return out;
}

export function blockAtLine(blocks: SpecBlock[], line: number): SpecBlock | undefined {
  return blocks.find((b) => line >= b.startLine && line < b.endLine);
}

const SPEC_PREVIEW_LINES = 15;

export function previewBlockCount(blocks: SpecBlock[], maxLines = SPEC_PREVIEW_LINES): number {
  let total = 0;
  for (const [i, block] of blocks.entries()) {
    total += block.text.split('\n').length;
    if (total >= maxLines) return i + 1;
  }
  return blocks.length;
}
