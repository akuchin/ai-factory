import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
    expect(doc.content[3]?.attrs).toBeUndefined();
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

  it('keeps a line break in a paragraph', () => {
    const types = markdownToAdf('one\ntwo').content[0]?.content?.map((n) => n.type);
    expect(types).toEqual(['text', 'hardBreak', 'text']);
  });
});
