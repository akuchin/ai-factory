import type { SpecVersionDto } from '@ai-factory/shared';
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import { errorText } from '../format';
import type { SpecLang } from '../storage';
import type { Translations } from '../translation';

export interface SpecTranslationSource {
  taskId: () => number;
  spec: () => SpecVersionDto | null;
  lang: () => SpecLang;
  replyCount: () => number;
  shown: () => boolean;
}

export function useSpecTranslation({ taskId, spec, lang, replyCount, shown }: SpecTranslationSource) {
  const maps = ref(new Map<string, Translations>());
  const translating = ref(false);
  const translationError = ref<string | null>(null);
  const mapKey = computed(() => {
    const version = spec()?.version;
    return version === undefined ? null : `${lang()}:${version}:${replyCount()}`;
  });
  const translations = computed(() =>
    lang() === 'en' || mapKey.value === null ? null : (maps.value.get(mapKey.value) ?? null),
  );

  watch(
    [mapKey, shown],
    async () => {
      const key = mapKey.value;
      const version = spec()?.version;
      const l = lang();
      translationError.value = null;
      translating.value = false;
      if (l === 'en' || !shown() || key === null || version === undefined) return;
      if (maps.value.has(key)) return;
      translating.value = true;
      try {
        const dto = await api.specTranslation(taskId(), version, l);
        maps.value.set(key, dto.translations);
      } catch (e) {
        if (mapKey.value === key) translationError.value = errorText(e);
      } finally {
        if (mapKey.value === key) translating.value = false;
      }
    },
    { immediate: true },
  );

  return { translations, translating, translationError };
}
