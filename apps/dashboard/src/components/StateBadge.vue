<script setup lang="ts">
import { computed } from 'vue';
import { TASK_STATE_INFO, type RunState, type TaskState } from '@ai-factory/shared';

const props = defineProps<{ state: TaskState | RunState }>();

const TONE: Record<TaskState | RunState, string> = {
  queued: '',
  spec_running: 'info',
  spec_review: 'warn',
  coding: 'info',
  reviewing: 'accent',
  needs_spec_change: 'warn',
  stories_running: 'info',
  epic_blocked: 'warn',
  pr_ready: 'ok',
  pr_closed: '',
  merged: 'accent',
  stopped: 'warn',
  failed: 'bad',
  cancelled: '',
  running: 'info',
  succeeded: 'ok',
  interrupted: 'warn',
};
const LIVE = new Set<TaskState | RunState>(['spec_running', 'coding', 'reviewing', 'stories_running', 'running']);

const title = computed(() =>
  props.state in TASK_STATE_INFO ? TASK_STATE_INFO[props.state as TaskState].title : props.state,
);
</script>

<template>
  <span class="badge" :class="TONE[state]">
    <span class="dot" :class="{ live: LIVE.has(state) }"></span>{{ title }}
  </span>
</template>
