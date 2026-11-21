<script setup lang="ts">
export interface Kpi {
  label: string;
  value: string | number;
  sub?: string;
  warn?: boolean;
  to?: string;
}

defineProps<{ tiles: Kpi[]; columns?: 4 }>();
</script>

<template>
  <UCard :ui="{ root: 'overflow-hidden', body: 'p-0 sm:p-0' }">
    <div
      class="-me-px -mb-px grid"
      :class="columns === 4 ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-[repeat(auto-fit,minmax(150px,1fr))]'"
    >
      <div v-for="t in tiles" :key="t.label" class="flex flex-col gap-0.5 border-e border-b border-default px-3.5 py-3">
        <div class="text-xs font-semibold text-muted">{{ t.label }}</div>
        <div class="text-[22px] font-semibold tabular-nums" :class="{ 'text-warning': t.warn }">{{ t.value }}</div>
        <RouterLink v-if="t.sub && t.to" :to="t.to" class="text-xs text-primary hover:underline">{{
          t.sub
        }}</RouterLink>
        <div v-else-if="t.sub" class="text-xs text-muted">{{ t.sub }}</div>
      </div>
    </div>
  </UCard>
</template>
