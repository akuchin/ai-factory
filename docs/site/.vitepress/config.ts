import { defineConfig } from 'vitepress';

const realTag =
  /^<\/?(ArchDiagram|HomePage|a|b|br|code|details|div|em|i|img|kbd|p|picture|source|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr)[\s/>]|^<!--/i;

type Token = {
  type: string;
  content: string;
  children: Token[] | null;
  attrGet(name: string): string | null;
  attrSet(name: string, value: string): void;
};

const docPages: Record<string, string> = {
  'README.md': '/guide/',
  'CONFIGURATION.md': '/reference/config',
  'MCP.md': '/reference/mcp',
  'USAGE.md': '/guide/usage',
  'OTHERS.md': '/reference/others',
  'SIMULATION.md': '/reference/simulation',
  'PIPELINE.md': '/reference/pipeline',
  'PROMPTS.md': '/reference/prompts',
  'DECISIONS.md': '/reference/decisions',
  'ARCHITECTURE.md': '/architecture/details',
};

const docLink = /^(?:\.\.\/|docs\/)?([A-Z]+\.md)(#.*)?$/;
const repoLink = /^(?:\.\.\/)?((?:charts|infra)\/[^#]+|SECURITY\.md|LICENSE)(#.*)?$/;
const repoBlob = 'https://github.com/akuchin/ai-factory/blob/master/';

function linkDocPages(tokens: Token[]) {
  for (const token of tokens) {
    if (token.type === 'link_open') {
      const href = token.attrGet('href') ?? '';
      const doc = docLink.exec(href);
      const file = repoLink.exec(href);
      if (doc && docPages[doc[1]]) {
        token.attrSet('href', docPages[doc[1]] + (doc[2] ?? ''));
      } else if (file) {
        token.attrSet('href', repoBlob + file[1] + (file[2] ?? ''));
      }
    }
    if (token.children) {
      linkDocPages(token.children);
    }
  }
}

function escapePlaceholders(tokens: Token[]) {
  for (const token of tokens) {
    if ((token.type === 'html_inline' || token.type === 'html_block') && !realTag.test(token.content.trim())) {
      token.type = token.type === 'html_inline' ? 'text' : 'paragraph_text';
    }
    if (token.children) {
      escapePlaceholders(token.children);
    }
  }
}

export default defineConfig({
  markdown: {
    config(md) {
      md.core.ruler.push('escape_placeholders', (state) => {
        escapePlaceholders(state.tokens as Token[]);
        linkDocPages(state.tokens as Token[]);
      });
      md.renderer.rules.paragraph_text = (tokens, idx) => `<p>${md.utils.escapeHtml(tokens[idx].content)}</p>`;
      const fence = md.renderer.rules.fence;
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx];
        if (token.info.trim() === 'mermaid') {
          return `<div class="mermaid-diagram" data-source="${md.utils.escapeHtml(token.content)}"></div>`;
        }
        return fence ? fence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
      };
    },
  },
  title: 'AI Factory',
  description:
    'Spec-driven development, fully automated: from an idea to code ready to ship. You work on quality, not on managing chats and agents.',
  base: process.env.DOCS_BASE ?? '/',
  cleanUrls: true,
  srcExclude: ['README.md', 'diagrams/**'],
  lastUpdated: true,
  ignoreDeadLinks: true,
  head: [
    ['meta', { name: 'author', content: 'Artem Kuchyn' }],
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${process.env.DOCS_BASE ?? '/'}logo.svg` }],
  ],
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Guide', link: '/guide/' },
      { text: 'Architecture', link: '/architecture/' },
      { text: 'Reference', link: '/reference/config' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Get started', link: '/guide/' },
            { text: 'Use the dashboard', link: '/guide/usage' },
          ],
        },
      ],
      '/architecture/': [
        {
          text: 'Architecture',
          items: [
            { text: 'Overview', link: '/architecture/' },
            { text: 'Triggers', link: '/architecture/triggers' },
            { text: 'Where the work runs', link: '/architecture/runtime' },
            { text: 'From issue to merge', link: '/architecture/task-lifecycle' },
            { text: 'PR round', link: '/architecture/pr-round' },
          ],
        },
        { text: 'Details', items: [{ text: 'Architecture document', link: '/architecture/details' }] },
      ],
      '/reference/': [
        {
          text: 'Reference',
          items: [
            { text: 'Factory configuration', link: '/reference/config' },
            { text: 'Pipeline configuration', link: '/reference/pipeline' },
            { text: 'MCP server', link: '/reference/mcp' },
            { text: 'Simulated agent', link: '/reference/simulation' },
            { text: 'Other topics', link: '/reference/others' },
            { text: 'Prompts', link: '/reference/prompts' },
            { text: 'Decisions', link: '/reference/decisions' },
          ],
        },
      ],
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/akuchin/ai-factory' }],
    search: { provider: 'local' },
    outline: [2, 3],
  },
});
