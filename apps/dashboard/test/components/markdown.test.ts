import { describe, expect, it } from 'vitest';
import MarkdownBlock from '../../src/components/MarkdownBlock.vue';
import { mermaidSource, renderMarkdown, renderMermaid } from '../../src/markdown';
import { serve, show } from './app';

const parsed = (text: string) => {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(text);
  return box;
};

describe('the text of an agent on the page', () => {
  it.each([
    '<img src=x onerror=alert(1)>',
    'Text <script>alert(1)</script>',
    '<iframe src="https://evil.example"></iframe>',
    '<a href="https://evil.example" onclick="alert(1)">x</a>',
  ])('shows raw HTML as text: %s', (text) => {
    const box = parsed(text);
    expect(box.querySelector('img, script, iframe, a[onclick]')).toBeNull();
    expect(box.textContent?.trim()).toBe(text);
  });

  it.each(['[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))', '[x](data:text/html,1)', '[x](vbscript:x)'])(
    'makes no link that runs code: %s',
    (text) => {
      expect(parsed(text).querySelector('a')).toBeNull();
    },
  );

  it('makes the usual links and the formatting', () => {
    const box = parsed('**bold** [x](https://example.com/a) https://example.com/b');
    expect(box.querySelector('strong')?.textContent).toBe('bold');
    expect([...box.querySelectorAll('a')].map((a) => a.href)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ]);
  });

  it('shows a mark in place of a screenshot that does not load', async () => {
    const { wrapper } = await show(MarkdownBlock, { text: '![Card](/api/x.png)', markBrokenImages: true });
    wrapper.find('img').element.dispatchEvent(new Event('error'));
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain('Card: cannot be loaded');
  });

  it('puts no raw HTML in a block of the page', async () => {
    serve({});
    await show(MarkdownBlock, { text: 'Hello <img src=x onerror=alert(1)>', mermaid: false });
    expect(document.body.textContent).toContain('Hello <img');
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('a Mermaid diagram of an agent', () => {
  it('gets no link that runs code and no HTML', async () => {
    Object.assign(SVGElement.prototype, {
      getBBox: () => ({ x: 0, y: 0, width: 10, height: 10 }),
      getComputedTextLength: () => 10,
    });
    const svg = await renderMermaid(
      'flowchart LR\n  a["<img src=x onerror=alert(1)>One"] --> b[Two]\n  click a call alert()\n  click b "javascript:alert(1)"',
      false,
    );
    const box = document.createElement('div');
    box.innerHTML = svg;
    expect(box.textContent).toContain('Two');
    const active = [...box.querySelectorAll('*')]
      .flatMap((element) => [...element.attributes])
      .filter((a) => /^on/i.test(a.name) || /javascript:/i.test(a.value));
    expect(active.map((a) => `${a.name}=${a.value}`)).toEqual([]);
    expect(box.querySelector('img, script, foreignObject')).toBeNull();
  });

  it.each(['```mermaid\nflowchart LR\n  a --> b\n```', '  ``` mermaid title\nflowchart LR\n  a --> b\n  ```'])(
    'reads the source out of the block %j',
    (block) => {
      expect(mermaidSource(block)).toBe('flowchart LR\n  a --> b');
    },
  );
});
