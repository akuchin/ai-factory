import { describe, expect, it } from 'vitest';
import { useChoice } from '../src/composables/useChoice';

describe('the choice of a tab, a radio group, or a select', () => {
  it('takes a known value', () => {
    const chosen = useChoice(['a', 'b'], 'a');
    chosen.value = 'b';
    expect(chosen.value).toBe('b');
  });

  it.each(['c', '', 1])('keeps the last value for the unknown value %j', (unknown) => {
    const chosen = useChoice(['a', 'b'], 'a');
    chosen.value = 'b';
    chosen.value = unknown;
    expect(chosen.value).toBe('b');
  });
});
