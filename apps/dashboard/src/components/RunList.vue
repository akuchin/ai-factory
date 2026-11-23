<script setup lang="ts">
import { computed } from 'vue';
import type { RunDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { cost, duration, time } from '../format';
import StateBadge from './StateBadge.vue';
import AgentIcon from './AgentIcon.vue';

const props = defineProps<{ runs: RunDto[]; selected: string | null }>();
const emit = defineEmits<{ open: [id: string] }>();

const now = useNow();
const runMs = (r: RunDto) => (r.finishedAt ? Date.parse(r.finishedAt) : now.value) - Date.parse(r.startedAt);

const active = computed(() => props.runs.filter((r) => r.state === 'running').reverse());
const groups = computed(() => {
  const out: { key: string; label: string; runs: RunDto[] }[] = [];
  for (const r of [...props.runs].reverse()) {
    if (r.state === 'running') continue;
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
  <UCard :ui="{ body: 'flex flex-col gap-2 p-4 sm:p-4' }">
    <div class="flex items-baseline justify-between">
      <h2 class="text-[15px] font-semibold text-highlighted">Runs</h2>
      <span class="text-xs text-muted">{{ runs.length }}</span>
    </div>
    <div v-if="runs.length === 0" class="text-xs text-muted">No runs yet.</div>

    <div
      v-for="r in active"
      :key="r.id"
      class="flex flex-col gap-1 border px-2.5 py-2 github:rounded-md"
      :class="r.id === selected ? 'border-primary bg-primary/10' : 'border-info bg-info/10'"
    >
      <div class="flex items-center justify-between gap-2">
        <b>{{ r.step }}</b>
        <StateBadge :state="r.state" />
      </div>
      <span class="text-xs text-muted"
        >{{ r.runner ?? 'waiting' }} · {{ duration(runMs(r)) }} · <AgentIcon :agent="r.agent" />
        }}<template v-if="r.model"> · {{ r.model }}</template></span
      >
      <span v-if="r.waitingFor" class="text-xs">{{ r.waitingFor }}</span>
      <UButton
        color="neutral"
        variant="outline"
        size="xs"
        icon="i-lucide-scroll-text"
        label="See log"
        class="self-start"
        @click="emit('open', r.id)"
      />
    </div>

    <div v-for="g in groups" :key="g.key" class="flex flex-col gap-0.5">
      <div class="px-0.5 pt-1 pb-0.5 text-xs font-semibold text-muted">{{ g.label }}</div>
      <UTooltip
        v-for="r in g.runs"
        :key="r.id"
        :text="r.summary ?? undefined"
        :disabled="!r.summary"
        :ui="{ content: 'h-auto max-w-sm', text: 'whitespace-normal' }"
      >
        <UButton
          color="neutral"
          variant="ghost"
          class="w-full flex-col items-stretch gap-0.5 border px-2 py-1.5 text-left font-normal github:rounded-md"
          :class="r.id === selected ? 'border-primary bg-primary/10' : 'border-transparent'"
          @click="emit('open', r.id)"
        >
          <span class="flex items-center justify-between gap-2">
            <span
              ><b>{{ r.step }}</b
              ><span v-if="r.attempt > 1" class="text-xs text-muted"> · attempt {{ r.attempt }}</span></span
            >
            <StateBadge :state="r.state" />
          </span>
          <span class="text-xs text-muted"
            >{{ time(r.startedAt) }} · {{ duration(runMs(r)) }} · {{ cost(r.usage.costUsd) }} ·
            <AgentIcon :agent="r.agent" />
            }}<template v-if="r.model"> · {{ r.model }}</template></span
          >
          <span v-if="r.error" class="line-clamp-2 text-xs text-error">{{ r.error }}</span>
          <span v-else-if="r.summary" class="line-clamp-2 text-xs">{{ r.summary }}</span>
          <span v-if="r.findings.length" class="text-xs" :class="{ 'text-error': blocking(r) }"
            >{{ r.findings.length }} findings<template v-if="blocking(r)">, {{ blocking(r) }} blocking</template></span
          >
        </UButton>
      </UTooltip>
    </div>
  </UCard>
</template>
