import MarkdownIt from 'markdown-it';
import type { Theme } from './theme';

/** Raw HTML is off: the text comes from an agent, so the page must not run it. */
const md = new MarkdownIt({ html: false, linkify: true });

export function renderMarkdown(text: string): string {
  return md.render(text);
}

/** The code of a ```mermaid block without the fence lines. */
export function mermaidSource(block: string): string {
  return block.replace(/^\s*```+\s*mermaid[^\n]*\n/, '').replace(/\n\s*```+\s*$/, '');
}

let counter = 0;
let loaded: Promise<typeof import('mermaid')['default']> | null = null;

/** The library loads on the first diagram, because it is large. */
export async function renderMermaid(source: string, theme: Theme): Promise<string> {
  loaded ??= import('mermaid').then((m) => m.default);
  const mermaid = await loaded;
  // The theme is a global setting of Mermaid, so it is set again before each render.
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: theme === 'dark' ? 'dark' : 'default',
    // Mermaid 11.17 cuts an HTML label that is wider than 200px: the label stays on one line in a box of 200px.
    // SVG labels wrap correctly.
    htmlLabels: false,
  });
  const { svg } = await mermaid.render(`mmd-${++counter}`, source);
  return svg;
}
