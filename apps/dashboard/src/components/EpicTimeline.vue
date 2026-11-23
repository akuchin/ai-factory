<script setup lang="ts">
import { computed } from 'vue';
import type { EpicDto, StateLogEntryDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { stateRow } from '../timeline';
import { cost } from '../format';
import TimelineChart, { type ChartRow } from './TimelineChart.vue';

const props = defineProps<{ epic: EpicDto; history: StateLogEntryDto[] }>();

const now = useNow(30_000);

const rows = computed<ChartRow[]>(() => [
  { row: stateRow('epic', props.history, true, now.value), label: 'Epic' },
  ...[...props.epic.stories, ...props.epic.fixStories].map((s) => ({
    row: stateRow(s.key, s.history, false, now.value),
    label: s.key,
    mono: true,
    hint: s.title,
    aside: s.costUsd ? cost(s.costUsd) : undefined,
  })),
]);
</script>

<template>
  <TimelineChart :rows="rows" subject="epic" />
</template>
