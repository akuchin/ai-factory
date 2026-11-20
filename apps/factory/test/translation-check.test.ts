import { describe, expect, it } from 'vitest';
import { checkTranslation } from '../src/translation/check';

const item = (kind: 'paragraph' | 'list_item' | 'text') => ({ hash: 'h', kind, text: 'x' });

describe('checkTranslation', () => {
  it('accepts one block of the same kind', () => {
    expect(checkTranslation(item('paragraph'), 'Привет')).toBe(true);
    expect(checkTranslation(item('list_item'), '- один\n  - два')).toBe(true);
  });

  it('rejects two blocks, another kind, and an empty text', () => {
    expect(checkTranslation(item('paragraph'), 'Один\n\nДва')).toBe(false);
    expect(checkTranslation(item('paragraph'), '# Заголовок')).toBe(false);
    expect(checkTranslation(item('paragraph'), '  ')).toBe(false);
  });

  it("accepts a 'text' item with a multi-line text and rejects an empty one", () => {
    expect(checkTranslation(item('text'), 'Один\n\n- два\n- три')).toBe(true);
    expect(checkTranslation(item('text'), ' \n')).toBe(false);
  });
});
