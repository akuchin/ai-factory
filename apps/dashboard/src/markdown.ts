import MarkdownIt from 'markdown-it';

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
export async function renderMermaid(source: string): Promise<string> {
  loaded ??= import('mermaid').then((m) => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    m.default.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: dark ? 'dark' : 'default',
      // Mermaid 11.17 cuts an HTML label that is wider than 200px: the label stays on one line in a box of 200px.
      // SVG labels wrap correctly.
      htmlLabels: false,
    });
    return m.default;
  });
  const mermaid = await loaded;
  const { svg } = await mermaid.render(`mmd-${++counter}`, source);
  return svg;
}
