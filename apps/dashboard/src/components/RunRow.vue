<script setup lang="ts">
import { computed } from 'vue';
import type { RunDto, RunState } from '@ai-factory/shared';
import { cost, duration, time } from '../format';
import AgentIcon from './AgentIcon.vue';

const props = defineProps<{ run: RunDto; selected: boolean; maxCost: number; now: number }>();
const emit = defineEmits<{ open: [id: string] }>();

const runMs = computed(
  () => (props.run.finishedAt ? Date.parse(props.run.finishedAt) : props.now) - Date.parse(props.run.startedAt),
);

const DOT: Record<RunState, string> = {
  running: 'bg-info animate-pulse',
  detached: 'bg-info animate-pulse',
  succeeded: 'bg-success',
  failed: 'bg-error',
  interrupted: 'bg-warning',
  cancelled: 'bg-(--ui-text-muted)',
};

const costShare = computed(() =>
  props.maxCost ? `${Math.round((props.run.usage.costUsd / props.maxCost) * 100)}%` : '0%',
);
const blocking = computed(() => props.run.findings.filter((f) => f.severity === 'blocking').length);
</script>

<template>
  <UButton
    color="neutral"
    variant="ghost"
    class="w-full flex-col items-stretch gap-1 px-2.5 py-2 text-left font-normal"
    :class="selected ? 'bg-primary/10 ring-1 ring-primary/40 ring-inset' : ''"
    :aria-pressed="selected"
    @click="emit('open', run.id)"
  >
    <span class="flex items-center gap-2">
      <span class="size-2 shrink-0 rounded-full" :class="run.neededRepos ? DOT.cancelled : DOT[run.state]"></span>
      <b class="text-highlighted">{{ run.step }}</b>
      <span v-if="run.attempt > 1" class="text-xs text-muted">attempt {{ run.attempt }}</span>
      <span class="ml-auto text-xs text-muted tabular-nums">{{ duration(runMs) }}</span>
      <span class="w-14 text-right text-[13px] font-semibold tabular-nums">{{ cost(run.usage.costUsd) }}</span>
    </span>
    <span class="block h-[3px] rounded-full bg-(--ui-border)"
      ><span class="block h-full rounded-full bg-primary/50" :style="{ width: costShare }"></span></span
    >
    <span class="flex min-w-0 items-center gap-1 text-xs text-muted"
      ><span class="shrink-0">{{ time(run.startedAt) }} ·</span> <AgentIcon :agent="run.agent" />
      <span v-if="run.model" class="truncate">{{ run.model }}</span></span
    >
    <span v-if="run.waitingFor" class="text-xs">{{ run.waitingFor }}</span>
    <span v-else-if="run.neededRepos" class="truncate text-xs"
      >Asked for repositories: {{ run.neededRepos.join(', ') }}. Started again.</span
    >
    <span v-else-if="run.error" class="truncate text-xs text-error">{{ run.error }}</span>
    <span v-else-if="run.summary" class="truncate text-[13px]">{{ run.summary }}</span>
    <span v-if="run.findings.length" class="text-xs" :class="{ 'text-error': blocking }"
      >{{ run.findings.length }} findings<template v-if="blocking">, {{ blocking }} blocking</template></span
    >
  </UButton>
</template>
