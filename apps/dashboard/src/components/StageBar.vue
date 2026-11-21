<script setup lang="ts">
import { computed } from 'vue';
import { LEAD_STAGES, LEAD_STAGE_TITLES, type LeadStage } from '@ai-factory/shared';
import { duration } from '../format';

const props = defineProps<{ totalMs: Record<LeadStage, number> }>();

const total = computed(() => LEAD_STAGES.reduce((n, k) => n + props.totalMs[k], 0));
const parts = computed(() =>
  LEAD_STAGES.map((k, i) => ({
    key: k,
    title: LEAD_STAGE_TITLES[k],
    ms: props.totalMs[k],
    share: total.value ? props.totalMs[k] / total.value : 0,
    color: `var(--viz-${i + 1})`,
  })),
);
const pct = (v: number) => (v > 0 && v < 0.01 ? '<1%' : `${Math.round(v * 100)}%`);
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <div class="flex h-7 gap-0.5" role="img" :aria-label="parts.map((p) => `${p.title} ${pct(p.share)}`).join(', ')">
      <template v-for="p in parts" :key="p.key">
        <UTooltip v-if="p.share > 0" :text="`${p.title}: ${pct(p.share)}, ${duration(p.ms)}`">
          <div class="h-full min-w-0.5 rounded" :style="{ flexGrow: p.share, flexBasis: 0, background: p.color }" />
        </UTooltip>
      </template>
    </div>
    <div class="flex flex-wrap gap-x-5 gap-y-1 text-xs">
      <span v-for="p in parts" :key="p.key" class="flex items-center gap-1.5" :class="{ 'opacity-60': !p.share }">
        <span class="size-2.5 rounded-sm" :style="{ background: p.color }" />
        <span class="text-muted">{{ p.title }}</span>
        <span class="font-semibold tabular-nums">{{ pct(p.share) }}</span>
        <span class="text-muted tabular-nums">{{ duration(p.ms) }}</span>
      </span>
    </div>
  </div>
</template>
