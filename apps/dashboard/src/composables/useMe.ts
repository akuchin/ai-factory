import type { MeDto } from '@ai-factory/shared';
import { readonly, ref } from 'vue';
import { api } from '../api';

const me = ref<MeDto | null>(null);
let started = false;

export const currentMe = readonly(me);

export function useMe() {
  if (!started) {
    started = true;
    void api
      .me()
      .then((m) => {
        me.value = m;
      })
      .catch(() => {
        started = false;
      });
  }
  return currentMe;
}
