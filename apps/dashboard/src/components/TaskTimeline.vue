<script setup lang="ts">
import { computed } from 'vue';
import type { TaskDetailDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { runRows, stateRow } from '../timeline';
import { cost } from '../format';
import TimelineChart, { type ChartRow } from './TimelineChart.vue';

const props = defineProps<{ task: Pick<TaskDetailDto, 'history' | 'runs'> }>();

const now = useNow(30_000);

const rows = computed<ChartRow[]>(() => [
  { row: stateRow('task', props.task.history, false, now.value), label: 'Task' },
  ...runRows(props.task.runs, now.value).map((row) => {
    const runs = props.task.runs.filter((r) => r.role === row.key);
    const usd = runs.reduce((n, r) => n + r.usage.costUsd, 0);
    return {
      row,
      label: row.key,
      sub: true,
      hint: `${runs.length} ${runs.length === 1 ? 'run' : 'runs'}`,
      aside: usd ? cost(usd) : undefined,
    };
  }),
]);
</script>

<template>
  <TimelineChart :rows="rows" subject="task" />
</template>
