<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { BOARD_COLUMNS, TASK_STATE_INFO, type TaskDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { ago, cost, duration } from '../format';
import StateBadge from '../components/StateBadge.vue';

const tasks = ref<TaskDto[]>([]);
const error = ref<string | null>(null);
const now = ref(Date.now());
let tick: ReturnType<typeof setInterval>;
onMounted(() => (tick = setInterval(() => (now.value = Date.now()), 1000)));
onBeforeUnmount(() => clearInterval(tick));

useChanges(['tasks'], async () => {
  try {
    tasks.value = await api.tasks();
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
});

const columns = computed(() =>
  BOARD_COLUMNS.map((c) => ({ ...c, tasks: tasks.value.filter((t) => TASK_STATE_INFO[t.state].column === c.id) })),
);

/** The finished run time plus the time of the active run. */
function workMs(t: TaskDto): number {
  return t.runMs + (t.activeRunStartedAt ? now.value - Date.parse(t.activeRunStartedAt) : 0);
}
</script>

<template>
  <div class="page-head">
    <h1>Board</h1>
    <span class="sub">{{ tasks.length }} tasks · updates live</span>
  </div>
  <p v-if="error" class="error-box">{{ error }}</p>

  <div class="board">
    <section v-for="col in columns" :key="col.id" class="column" :class="{ dim: col.tasks.length === 0 }">
      <header>
        <span>{{ col.title }}</span>
        <span class="count">{{ col.tasks.length }}</span>
      </header>
      <RouterLink v-for="t in col.tasks" :key="t.id" :to="`/tasks/${t.id}`" class="task card">
        <div class="task-top">
          <span class="mono sub">{{ t.repo }}#{{ t.issueNumber }}</span>
          <StateBadge :state="t.state" />
        </div>
        <div class="task-title">{{ t.title }}</div>
        <div v-if="t.step" class="sub step">
          step <b>{{ t.step }}</b><template v-if="t.round > 0"> · fix round {{ t.round }}</template>
        </div>
        <div v-if="t.error && TASK_STATE_INFO[t.state].column === 'attention'" class="task-error">{{ t.error }}</div>
        <div v-if="t.note" class="sub note">{{ t.note }}</div>
        <div class="task-meta">
          <span title="The sum of the agent run times">⏱ {{ duration(workMs(t)) }}</span>
          <span title="Cost (test values)">{{ cost(t.costUsd) }}</span>
          <span class="sub" :title="t.updatedAt">{{ ago(t.updatedAt, now) }}</span>
        </div>
        <span v-if="!t.labelPresent" class="badge warn label-removed">label removed</span>
      </RouterLink>
    </section>
  </div>
</template>

<style scoped>
.board {
  display: grid;
  grid-template-columns: repeat(8, minmax(180px, 1fr));
  gap: 12px;
  overflow-x: auto;
  padding-bottom: 8px;
}
.column {
  display: flex; flex-direction: column; gap: 8px;
  min-height: 160px;
  background: var(--surface-2);
  border-radius: var(--radius);
  padding: 10px;
}
.column.dim header { opacity: 0.6; }
.column header {
  display: flex; justify-content: space-between;
  font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--muted);
}
.count { font-variant-numeric: tabular-nums; }
.task { display: flex; flex-direction: column; gap: 6px; color: var(--text); padding: 10px 12px; }
.task:hover { text-decoration: none; border-color: var(--accent); }
.task-top { display: flex; justify-content: space-between; align-items: center; gap: 4px 6px; flex-wrap: wrap; }
.task-top .mono { overflow-wrap: anywhere; }
.task-title { font-weight: 550; }
.step, .note { font-size: 12.5px; }
.task-error { font-size: 12.5px; color: var(--bad); }
.task-meta { display: flex; flex-wrap: wrap; gap: 2px 10px; white-space: nowrap; font-size: 12.5px; font-variant-numeric: tabular-nums; }
.label-removed { align-self: flex-start; }
@media (max-width: 640px) {
  .board { grid-template-columns: 1fr; overflow-x: visible; }
  .column.dim { display: none; }
}
</style>
