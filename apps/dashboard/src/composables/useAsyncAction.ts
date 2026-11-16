import { ref } from 'vue';
import { errorText } from '../format';

export function useAsyncAction() {
  const busy = ref(false);
  const error = ref<string | null>(null);

  async function load(fn: () => Promise<unknown>): Promise<boolean> {
    error.value = null;
    try {
      await fn();
      return true;
    } catch (e) {
      error.value = errorText(e);
      return false;
    }
  }

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    busy.value = true;
    try {
      return await load(fn);
    } finally {
      busy.value = false;
    }
  }

  return { busy, error, run, load };
}
