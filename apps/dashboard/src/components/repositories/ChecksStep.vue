<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CandidateCheckDto, CheckStatus } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { errorLines } from '../../settings';
import BootstrapButton from './BootstrapButton.vue';
import LabelButton from './LabelButton.vue';

const props = defineProps<{ items: Record<string, unknown>[]; write: boolean }>();

const ICON: Record<CheckStatus, string> = {
  ok: 'i-lucide-check',
  fail: 'i-lucide-x',
  note: 'i-lucide-info',
  unknown: 'i-lucide-circle-help',
};
const COLOR: Record<CheckStatus, 'success' | 'error' | 'info' | 'neutral'> = {
  ok: 'success',
  fail: 'error',
  note: 'info',
  unknown: 'neutral',
};

const { busy, error, run } = useAsyncAction();
const results = ref<Record<string, CandidateCheckDto>>({});

const check = (item: Record<string, unknown>) =>
  run(async () => {
    results.value = { ...results.value, [String(item.repo)]: await api.checkRepository(item) };
  });

onMounted(async () => {
  await Promise.all(props.items.map(check));
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <p v-if="busy && Object.keys(results).length === 0" class="text-muted">Checking…</p>
    <div v-for="item in items" :key="String(item.repo)" class="flex flex-col gap-2">
      <h3 class="font-semibold">{{ item.repo }}</h3>
      <template v-if="results[String(item.repo)]">
        <ul v-if="results[String(item.repo)]?.errors.length" class="list-disc pl-5 text-error">
          <li v-for="l in errorLines(results[String(item.repo)]?.errors ?? [])" :key="l">{{ l }}</li>
        </ul>
        <p v-if="results[String(item.repo)]?.missingEnv.length">
          Variables not set (set them and restart the factory):
          <code v-for="k in results[String(item.repo)]?.missingEnv" :key="k">{{ k }} </code>
        </p>
        <ul class="grid gap-2">
          <li v-for="c in results[String(item.repo)]?.checks" :key="c.id" class="flex items-start gap-2.5">
            <UBadge :color="COLOR[c.status]" variant="subtle" :icon="ICON[c.status]" square class="shrink-0" />
            <div>
              <div>{{ c.title }}</div>
              <div class="text-xs text-muted">{{ c.detail }}</div>
            </div>
          </li>
        </ul>
        <div class="flex flex-wrap items-center gap-3">
          <LabelButton
            :checks="results[String(item.repo)]?.checks ?? []"
            :write="write"
            :item="item"
            @created="check(item)"
          />
          <BootstrapButton
            :repo="String(item.repo)"
            :checks="results[String(item.repo)]?.checks ?? []"
            :write="write"
            :item="item"
          />
        </div>
      </template>
    </div>
  </div>
</template>
