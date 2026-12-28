import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import RunList from '../../src/components/RunList.vue';
import { run } from '../helpers/run';
import { button, click, findButton, show } from './app';

const runs = [
  run('a', { state: 'failed', error: 'first error' }),
  run('b', { state: 'failed', error: 'second error' }),
  run('c', { state: 'failed' }),
];
const STACK = 'code: 2 failed attempts';

async function open(initial: string | null = null) {
  const selected = ref(initial);
  const list = ref(runs);
  const onOpen = vi.fn();
  const Page = defineComponent(() => () => h(RunList, { runs: list.value, selected: selected.value, onOpen }));
  const { wrapper } = await show(Page, {});
  const attempts = () => wrapper.text().includes('first error');
  return { wrapper, selected, list, onOpen, attempts };
}

describe('the Runs list', () => {
  it('shows a closed stack that a click opens, and opens an attempt', async () => {
    const { wrapper, onOpen, attempts } = await open();
    expect(wrapper.find('h2 + span').text()).toBe('3');
    expect(button(STACK).getAttribute('aria-expanded')).toBe('false');
    expect(attempts()).toBe(false);
    await click(STACK);
    expect(attempts()).toBe(true);
    await click(/first error/);
    expect(onOpen).toHaveBeenCalledWith('a');
    await click(STACK);
    expect(attempts()).toBe(false);
  });

  it('opens the stack of the open run, and keeps it open after the run closes', async () => {
    const { selected, attempts } = await open('a');
    expect(attempts()).toBe(true);
    await click(STACK);
    expect(attempts()).toBe(true);
    selected.value = null;
    await flushPromises();
    expect(attempts()).toBe(true);
  });

  it('keeps a stack open when it gets more runs', async () => {
    const { list, attempts } = await open();
    await click(STACK);
    list.value = [...runs, run('d')];
    await flushPromises();
    expect(findButton('code: 3 failed attempts')?.getAttribute('aria-expanded')).toBe('true');
    expect(attempts()).toBe(true);
  });
});
