<script setup lang="ts">
import { computed } from 'vue';
import { TASK_STATE_INFO, type RunState, type TaskState } from '@ai-factory/shared';

const props = defineProps<{ state: TaskState | RunState }>();

type Color = 'neutral' | 'primary' | 'success' | 'warning' | 'error' | 'info';

const COLOR: Record<TaskState | RunState, Color> = {
  queued: 'neutral',
  spec_running: 'info',
  spec_review: 'warning',
  coding: 'info',
  reviewing: 'primary',
  needs_spec_change: 'warning',
  stories_running: 'info',
  epic_blocked: 'warning',
  pr_ready: 'success',
  pr_checks: 'info',
  pr_closed: 'neutral',
  merged: 'primary',
  stopped: 'warning',
  failed: 'error',
  cancelled: 'neutral',
  running: 'info',
  detached: 'info',
  succeeded: 'success',
  interrupted: 'warning',
};
const LIVE = new Set<TaskState | RunState>([
  'spec_running',
  'coding',
  'reviewing',
  'stories_running',
  'running',
  'detached',
]);

const title = computed(() =>
  props.state in TASK_STATE_INFO ? TASK_STATE_INFO[props.state as TaskState].title : props.state,
);
</script>

<template>
  <UBadge :color="COLOR[state]" variant="subtle" class="whitespace-nowrap">
    <span class="size-1.5 rounded-full bg-current" :class="{ 'animate-pulse': LIVE.has(state) }"></span>{{ title }}
  </UBadge>
</template>
