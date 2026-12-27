<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { RunDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { cost } from '../format';
import { type RunStack, runGroups, stackText } from '../run-groups';
import RunRow from './RunRow.vue';

const props = defineProps<{ runs: RunDto[]; selected: string | null }>();
const emit = defineEmits<{ open: [id: string] }>();

const now = useNow();
const maxCost = computed(() => Math.max(0, ...props.runs.map((r) => r.usage.costUsd)));
const groups = computed(() => runGroups(props.runs));

const holdsSelected = (s: RunStack) => s.runs.some((r) => r.id === props.selected);
const selectedStack = computed(
  () => groups.value.flatMap((g) => g.items).find((i): i is RunStack => i.kind === 'stack' && holdsSelected(i))?.key,
);

const opened = ref(new Set<string>());
watch(
  selectedStack,
  (key) => {
    if (key) opened.value.add(key);
  },
  { immediate: true },
);

const isOpen = (s: RunStack) => opened.value.has(s.key) || holdsSelected(s);
function toggle(s: RunStack) {
  if (holdsSelected(s)) return;
  if (!opened.value.delete(s.key)) opened.value.add(s.key);
}
</script>

<template>
  <UCard :ui="{ body: 'flex flex-col gap-1 px-2 py-3 sm:px-2 sm:py-3' }">
    <div class="flex items-baseline gap-2 px-2.5 pb-1">
      <h2 class="text-[15px] font-semibold text-highlighted">Runs</h2>
      <span class="text-xs text-muted">{{ runs.length }}</span>
    </div>
    <div v-if="runs.length === 0" class="px-2.5 text-xs text-muted">No runs yet.</div>

    <div v-for="g in groups" :key="g.key" class="flex flex-col">
      <div class="px-2.5 pt-1.5 pb-0.5 text-xs font-semibold text-muted">{{ g.label }}</div>
      <template v-for="item in g.items" :key="item.kind === 'run' ? item.run.id : `stack-${item.key}`">
        <RunRow
          v-if="item.kind === 'run'"
          :run="item.run"
          :selected="item.run.id === selected"
          :max-cost="maxCost"
          :now="now"
          @open="emit('open', $event)"
        />
        <div v-else class="flex flex-col">
          <UButton
            color="neutral"
            variant="ghost"
            class="w-full flex-col items-stretch gap-0.5 px-2.5 py-1.5 text-left font-normal"
            :aria-expanded="isOpen(item)"
            :aria-label="`${item.step}: ${stackText(item.runs)}`"
            @click="toggle(item)"
          >
            <span class="flex items-center gap-2 text-xs text-muted">
              <UIcon :name="isOpen(item) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="shrink-0" />
              <span>{{ stackText(item.runs) }}</span>
              <span class="ml-auto w-14 text-right tabular-nums">{{ cost(item.costUsd) }}</span>
            </span>
            <span v-if="item.error" class="truncate text-xs text-error">{{ item.error }}</span>
          </UButton>
          <div v-if="isOpen(item)" class="ml-3 flex flex-col border-l border-(--ui-border) pl-1">
            <RunRow
              v-for="r in item.runs"
              :key="r.id"
              :run="r"
              :selected="r.id === selected"
              :max-cost="maxCost"
              :now="now"
              @open="emit('open', $event)"
            />
          </div>
        </div>
      </template>
    </div>
  </UCard>
</template>
