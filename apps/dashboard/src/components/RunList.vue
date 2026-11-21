<script setup lang="ts">
import { computed } from 'vue';
import type { RunDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { cost, duration, time } from '../format';
import StateBadge from './StateBadge.vue';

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
  <section class="card runs">
    <div class="runs-head">
      <h2>Runs</h2>
      <span class="sub small">{{ runs.length }}</span>
    </div>
    <div v-if="runs.length === 0" class="sub small">No runs yet.</div>

    <div v-for="r in active" :key="r.id" class="live" :class="{ selected: r.id === selected }">
      <div class="run-top">
        <b>{{ r.step }}</b>
        <StateBadge :state="r.state" />
      </div>
      <span class="sub small">{{ r.runner ?? 'waiting' }} · {{ duration(runMs(r)) }} · {{ r.model ?? r.agent }}</span>
      <span v-if="r.waitingFor" class="small">{{ r.waitingFor }}</span>
      <button class="small-btn see-log" @click="emit('open', r.id)">See log</button>
    </div>

    <div v-for="g in groups" :key="g.key" class="group">
      <div class="group-head sub small">{{ g.label }}</div>
      <button
        v-for="r in g.runs"
        :key="r.id"
        class="run"
        :class="{ selected: r.id === selected }"
        :title="r.summary ?? undefined"
        @click="emit('open', r.id)"
      >
        <span class="run-top">
          <span><b>{{ r.step }}</b><span v-if="r.attempt > 1" class="sub small"> · attempt {{ r.attempt }}</span></span>
          <StateBadge :state="r.state" />
        </span>
        <span class="sub small"
          >{{ time(r.startedAt) }} · {{ duration(runMs(r)) }} · {{ cost(r.usage.costUsd)
          }}<template v-if="r.model"> · {{ r.model }}</template></span
        >
        <span v-if="r.error" class="small bad clamp">{{ r.error }}</span>
        <span v-else-if="r.summary" class="small clamp">{{ r.summary }}</span>
        <span v-if="r.findings.length" class="small" :class="{ bad: blocking(r) }"
          >{{ r.findings.length }} findings<template v-if="blocking(r)">, {{ blocking(r) }} blocking</template></span
        >
      </button>
    </div>
  </section>
</template>

<style scoped>
.runs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.runs-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.runs-head h2 {
  margin: 0;
  font-size: 15px;
}
.live {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--info);
  background: var(--info-soft);
  border-radius: var(--radius);
  padding: 8px 10px;
}
.see-log {
  align-self: flex-start;
}
.group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.group-head {
  font-weight: 600;
  padding: 4px 2px 2px;
}
.run {
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid transparent;
  background: none;
  border-radius: var(--radius);
  padding: 6px 8px;
}
.run.selected,
.live.selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.run-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
