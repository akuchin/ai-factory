import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { adfToMarkdown, markdownToAdf } from '../src/jira/adf';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/jira/${name}`, import.meta.url), 'utf8');
const markdown = fixture('description.md').trimEnd();

describe('adfToMarkdown', () => {
  it('converts a recorded Jira description', () => {
    expect(adfToMarkdown(JSON.parse(fixture('description.adf.json')))).toBe(markdown);
  });

  it('gives an empty text for an empty or missing document', () => {
    expect(adfToMarkdown(undefined)).toBe('');
    expect(adfToMarkdown(null)).toBe('');
    expect(adfToMarkdown({ type: 'doc', version: 1, content: [] })).toBe('');
  });

  it('gives the child text of an unknown node', () => {
    const doc = {
      type: 'doc',
      content: [{ type: 'panel', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'inside' }] }] }],
    };
    expect(adfToMarkdown(doc)).toBe('inside');
    expect(adfToMarkdown({ type: 'doc', content: [{ type: 'weird', text: 'plain' }] })).toBe('plain');
  });

  it('converts the headings 1 to 6 and a mention with no @', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'A' }] },
        { type: 'heading', attrs: { level: 6 }, content: [{ type: 'text', text: 'B' }] },
        { type: 'paragraph', content: [{ type: 'mention', attrs: { text: 'Zed' } }] },
      ],
    };
    expect(adfToMarkdown(doc)).toBe('# A\n\n###### B\n\n@Zed');
  });
});

describe('markdownToAdf', () => {
  it('gives a valid document that converts back to the same Markdown', () => {
    const doc = markdownToAdf(markdown);
    expect(doc).toMatchObject({ type: 'doc', version: 1 });
    expect(adfToMarkdown(doc)).toBe(markdown);
  });

  it('builds the nodes of the main elements', () => {
    const doc = markdownToAdf('# T\n\n- a\n- b\n\n3. c\n\n```\nx\n```\n\n> q\n\nplain `c` and [l](https://x.y)');
    expect(doc.content.map((n) => n.type)).toEqual([
      'heading',
      'bulletList',
      'orderedList',
      'codeBlock',
      'blockquote',
      'paragraph',
    ]);
    expect(doc.content[2]?.attrs).toEqual({ order: 3 });
    expect(doc.content[3]?.attrs).toEqual({ language: 'text' });
    const marks = doc.content[5]?.content?.flatMap((n) => n.marks?.map((m) => m.type) ?? []);
    expect(marks).toEqual(['code', 'link']);
  });

  it('keeps an underscore in a word and a lone star', () => {
    const md = 'snake_case_name and 2 * 3';
    expect(markdownToAdf(md).content[0]?.content).toEqual([{ type: 'text', text: md }]);
  });

  it('gives an empty document for an empty text', () => {
    expect(markdownToAdf('')).toEqual({ type: 'doc', version: 1, content: [] });
  });

  it('keeps a line break in a paragraph and in a blockquote', () => {
    const types = (n?: { content?: { type: string }[] }) => n?.content?.map((c) => c.type);
    expect(types(markdownToAdf('one\ntwo').content[0])).toEqual(['text', 'hardBreak', 'text']);
    const quote = markdownToAdf('> one\n> two').content[0]?.content?.[0];
    expect(types(quote)).toEqual(['text', 'hardBreak', 'text']);
  });

  it('adds no extra nodes to a list, a heading, and a table', () => {
    const doc = markdownToAdf('# H\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |');
    expect(JSON.stringify(doc)).not.toContain('hardBreak');
    expect(JSON.stringify(doc)).not.toMatch(/"text":"[^"]* "/);
  });

  it('gives a table, strike, a task list, and an image', () => {
    const doc = markdownToAdf('| x | y |\n|---|---|\n| 1 | 2 |\n\n~~s~~\n\n- [ ] t\n- [x] d\n\n![i](https://x/y.png)');
    expect(doc.content.map((n) => n.type)).toEqual(['table', 'paragraph', 'taskList', 'mediaSingle']);
    expect(doc.content[1]?.content?.[0]?.marks?.[0]?.type).toBe('strike');
    expect(doc.content[2]?.content?.map((n) => n.attrs?.state)).toEqual(['TODO', 'DONE']);
  });

  it('gives no empty text node', () => {
    const json = JSON.stringify(markdownToAdf('~~s~~ ![i](https://x/y.png)'));
    expect(json).not.toContain('"text":""');
  });

  it('does not put raw ADF in the document', () => {
    const doc = markdownToAdf('a\n\n<adf>{"type":"rule"}</adf>\n\nb');
    expect(JSON.stringify(doc)).not.toContain('"type":"rule"}]');
    expect(doc.content.some((n) => n.type === 'rule')).toBe(false);
    expect(adfToMarkdown(doc)).toContain('<adf>{"type":"rule"}</adf>');
  });

  it('does not throw for ADF with JSON that is not valid', () => {
    const doc = markdownToAdf('<adf>\n{not json\n</adf>');
    expect(adfToMarkdown(doc)).toContain('<adf>');
    expect(adfToMarkdown(doc)).toContain('{not json');
  });

  it('keeps other HTML as text with no marker', () => {
    const doc = markdownToAdf('<details>x</details> and <b>y</b>');
    expect(adfToMarkdown(doc)).toBe('<details>x</details> and <b>y</b>');
    expect(JSON.stringify(doc)).not.toContain('​');
  });

  it('keeps the text of a code block', () => {
    const doc = markdownToAdf('```\nx<y <b>\n```');
    expect(doc.content[0]?.content?.[0]?.text).toBe('x<y <b>');
  });
});

describe('markdownToAdf when the library throws', () => {
  it('gives plain-text paragraphs with the source text', async () => {
    vi.resetModules();
    vi.doMock('marklassian', () => ({
      markdownToAdf: () => {
        throw new Error('boom');
      },
    }));
    const { markdownToAdf: wrapped } = await import('../src/jira/adf');
    const doc = wrapped('one\n\ntwo <b>');
    expect(doc.content.map((n) => n.content?.[0]?.text)).toEqual(['one', undefined, 'two <b>']);
    vi.doUnmock('marklassian');
  });
});
