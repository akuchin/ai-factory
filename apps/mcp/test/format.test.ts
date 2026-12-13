import { describe, expect, it } from 'vitest';
import { errorMessage } from '../src/format';

describe('errorMessage', () => {
  it('gives the message of an Error', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
  });

  it('gives the text of another value', () => {
    expect(errorMessage('text')).toBe('text');
    expect(errorMessage(42)).toBe('42');
    expect(errorMessage(undefined)).toBe('undefined');
  });
});
