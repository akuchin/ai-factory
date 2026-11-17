import { describe, expect, it } from 'vitest';
import { errorText } from '../src/temporal/error-text';

describe('errorText', () => {
  it('returns the message of an Error', () => {
    expect(errorText(new Error('a'))).toBe('a');
  });

  it('adds the message of an Error cause', () => {
    expect(errorText(new Error('a', { cause: new Error('b') }))).toBe('a: b');
  });

  it('ignores a cause that is not an Error', () => {
    expect(errorText(new Error('a', { cause: 'b' }))).toBe('a');
  });

  it('converts a value that is not an Error to a string', () => {
    expect(errorText('x')).toBe('x');
    expect(errorText(42)).toBe('42');
    expect(errorText(undefined)).toBe('undefined');
  });
});
