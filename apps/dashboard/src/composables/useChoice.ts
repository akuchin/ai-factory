import { computed, shallowRef, type WritableComputedRef } from 'vue';

export function useChoice<T extends string>(
  values: readonly T[],
  initial: NoInfer<T>,
): WritableComputedRef<T, string | number> {
  const chosen = shallowRef<T>(initial);
  return computed({
    get: () => chosen.value,
    set: (next: string | number) => {
      const known = values.find((value) => value === next);
      if (known !== undefined) chosen.value = known;
    },
  });
}
