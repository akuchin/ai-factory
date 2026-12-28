import { flushPromises } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import LogView from '../../src/components/LogView.vue';
import { show } from './app';

const follow = () => {
  const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]');
  if (!box) throw new Error('No follow checkbox');
  return box;
};

describe('the log of a run', () => {
  it('turns "follow" off and on again with a click', async () => {
    await show(LogView, { runId: 'r1', open: true });
    const states = [follow().getAttribute('aria-checked')];
    for (let i = 0; i < 2; i += 1) {
      follow().click();
      await flushPromises();
      states.push(follow().getAttribute('aria-checked'));
    }
    expect(states).toEqual(['true', 'false', 'true']);
  });
});
