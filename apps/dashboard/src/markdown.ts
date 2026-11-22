import MarkdownIt from 'markdown-it';

/** why: Raw HTML is off: the text comes from an agent, so the page must not run it. */
const md = new MarkdownIt({ html: false, linkify: true });

export function renderMarkdown(text: string): string {
  return md.render(text);
}

export function mermaidSource(block: string): string {
  return block.replace(/^\s*```+\s*mermaid[^\n]*\n/, '').replace(/\n\s*```+\s*$/, '');
}

let counter = 0;
let loaded: Promise<typeof import('mermaid')['default']> | null = null;

export async function renderMermaid(source: string, dark: boolean): Promise<string> {
  loaded ??= import('mermaid').then((m) => m.default);
  const mermaid = await loaded;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: dark ? 'dark' : 'default',
    htmlLabels: false,
  });
  const { svg } = await mermaid.render(`mmd-${++counter}`, source);
  return svg;
}
