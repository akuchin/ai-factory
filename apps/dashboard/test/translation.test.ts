import { splitBlocks, textHash } from '@ai-factory/shared';
import { describe, expect, it } from 'vitest';
import { blockView, commentBody, translated } from '../src/translation';

const [para, code, diagram] = splitBlocks(
  'Hello world\n\n```ts\nlet a = 1;\n```\n\n```mermaid\ngraph TD\n  A-->B\n```\n',
);

describe('blockView', () => {
  it('gives the translation of a paragraph', () => {
    expect(blockView(para, { [para.hash]: 'Привет' })).toEqual({
      text: 'Привет',
      untranslated: false,
    });
  });

  it('gives English and the mark when there is no translation', () => {
    expect(blockView(para, {})).toEqual({
      text: para.text,
      untranslated: true,
    });
  });

  it('keeps code and diagrams in English', () => {
    expect(code.kind).toBe('code');
    expect(diagram.kind).toBe('mermaid');
    const map = { [code.hash]: 'x', [diagram.hash]: 'y' };
    expect(blockView(code, map)).toEqual({
      text: code.text,
      untranslated: false,
    });
    expect(blockView(diagram, map)).toEqual({
      text: diagram.text,
      untranslated: false,
    });
  });

  it('gives English with no mark when there is no map', () => {
    expect(blockView(para, null)).toEqual({
      text: para.text,
      untranslated: false,
    });
  });
});

describe('translated', () => {
  it('finds a text by the hash of the full text', () => {
    const text = '  Reply with spaces\n';
    expect(translated(text, { [textHash(text)]: 'Ответ' })).toBe('Ответ');
  });

  it('gives the text when the hash is missing or the map is null', () => {
    expect(translated('Reply', {})).toBe('Reply');
    expect(translated('Reply', null)).toBe('Reply');
  });
});

describe('commentBody', () => {
  it('shows the original only in the language of the comment', () => {
    const c = { body: 'Hello', bodyOriginal: 'Привет', lang: 'ru' };
    expect(commentBody(c, 'ru')).toBe('Привет');
    expect(commentBody(c, 'it')).toBe('Hello');
    expect(commentBody(c, 'en')).toBe('Hello');
  });

  it('shows the body of a comment with no original in each mode', () => {
    const c = { body: 'Old', bodyOriginal: null, lang: null };
    expect(commentBody(c, 'ru')).toBe('Old');
    expect(commentBody(c, 'en')).toBe('Old');
  });
});
