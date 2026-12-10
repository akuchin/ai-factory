<script setup lang="ts">
import { computed } from 'vue';
import type { RunDto, RunState } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { cost, duration, time } from '../format';
import AgentIcon from './AgentIcon.vue';

const props = defineProps<{ runs: RunDto[]; selected: string | null }>();
const emit = defineEmits<{ open: [id: string] }>();

const now = useNow();
const runMs = (r: RunDto) => (r.finishedAt ? Date.parse(r.finishedAt) : now.value) - Date.parse(r.startedAt);

const DOT: Record<RunState, string> = {
  running: 'bg-info animate-pulse',
  detached: 'bg-info animate-pulse',
  succeeded: 'bg-success',
  failed: 'bg-error',
  interrupted: 'bg-warning',
  cancelled: 'bg-(--ui-text-muted)',
};

const maxCost = computed(() => Math.max(0, ...props.runs.map((r) => r.usage.costUsd)));
const costShare = (r: RunDto) => (maxCost.value ? `${Math.round((r.usage.costUsd / maxCost.value) * 100)}%` : '0%');

const isLive = (r: RunDto) => r.state === 'running' || r.state === 'detached';

const groups = computed(() => {
  const out: { key: string; label: string; runs: RunDto[] }[] = [];
  const running = props.runs.filter((r) => isLive(r)).reverse();
  if (running.length) out.push({ key: 'running', label: 'running now', runs: running });
  for (const r of [...props.runs].reverse()) {
    if (isLive(r)) continue;
    const key = `${r.prRound}:${r.round}`;
    let g = out.find((x) => x.key === key);
    if (!g) {
      g = { key, label: `${r.prRound ? `PR round ${r.prRound} · ` : ''}round ${r.round}`, runs: [] };
      out.push(g);
    }
    g.runs.push(r);
  }
  return out;
});
const blocking = (r: RunDto) => r.findings.filter((f) => f.severity === 'blocking').length;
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
      <UButton
        v-for="r in g.runs"
        :key="r.id"
        color="neutral"
        variant="ghost"
        class="w-full flex-col items-stretch gap-1 px-2.5 py-2 text-left font-normal"
        :class="r.id === selected ? 'bg-primary/10 ring-1 ring-primary/40 ring-inset' : ''"
        :aria-pressed="r.id === selected"
        @click="emit('open', r.id)"
      >
        <span class="flex items-center gap-2">
          <span class="size-2 shrink-0 rounded-full" :class="r.neededRepos ? DOT.cancelled : DOT[r.state]"></span>
          <b class="text-highlighted">{{ r.step }}</b>
          <span v-if="r.attempt > 1" class="text-xs text-muted">attempt {{ r.attempt }}</span>
          <span class="ml-auto text-xs text-muted tabular-nums">{{ duration(runMs(r)) }}</span>
          <span class="w-14 text-right text-[13px] font-semibold tabular-nums">{{ cost(r.usage.costUsd) }}</span>
        </span>
        <span class="block h-[3px] rounded-full bg-(--ui-border)"
          ><span class="block h-full rounded-full bg-primary/50" :style="{ width: costShare(r) }"></span></span
        >
        <span class="flex min-w-0 items-center gap-1 text-xs text-muted"
          ><span class="shrink-0">{{ time(r.startedAt) }} ·</span> <AgentIcon :agent="r.agent" />
          <span v-if="r.model" class="truncate">{{ r.model }}</span></span
        >
        <span v-if="r.waitingFor" class="text-xs">{{ r.waitingFor }}</span>
        <span v-else-if="r.neededRepos" class="truncate text-xs"
          >Asked for repositories: {{ r.neededRepos.join(', ') }}. Started again.</span
        >
        <span v-else-if="r.error" class="truncate text-xs text-error">{{ r.error }}</span>
        <span v-else-if="r.summary" class="truncate text-[13px]">{{ r.summary }}</span>
        <span v-if="r.findings.length" class="text-xs" :class="{ 'text-error': blocking(r) }"
          >{{ r.findings.length }} findings<template v-if="blocking(r)">, {{ blocking(r) }} blocking</template></span
        >
      </UButton>
    </div>
  </UCard>
</template>
