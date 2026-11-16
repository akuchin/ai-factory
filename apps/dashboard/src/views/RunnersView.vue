<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { RunnerDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { ago } from '../format';

const runners = ref<RunnerDto[]>([]);
const error = ref<string | null>(null);
const now = ref(Date.now());

async function load() {
  try {
    runners.value = await api.runners();
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
useChanges(['runners', 'tasks'], load);
// The online state depends on the time of the last heartbeat, so reload it regularly.
let timer: ReturnType<typeof setInterval>;
onMounted(
  () =>
    (timer = setInterval(() => {
      now.value = Date.now();
      void load();
    }, 10000)),
);
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <div class="page-head">
    <h1>Runners</h1>
    <span class="sub">A runner executes agent runs. One run uses one slot.</span>
  </div>
  <p v-if="error" class="error-box">{{ error }}</p>
  <div class="list">
    <section v-for="r in runners" :key="r.name" class="card runner">
      <div class="head">
        <h2>{{ r.name }}</h2>
        <span class="badge" :class="r.state === 'online' ? 'ok' : 'bad'"><span class="dot"></span>{{ r.state }}</span>
      </div>
      <div class="sub">
        type <code>{{ r.type }}</code> · host <code>{{ r.host }}</code> · last seen {{ ago(r.lastSeenAt, now) }}
      </div>
      <div class="slots" :aria-label="`${r.busy} of ${r.slots} slots busy`">
        <span v-for="i in r.slots" :key="i" class="slot" :class="{ busy: i <= r.busy }"></span>
        <span class="sub">{{ r.busy }} / {{ r.slots }} slots busy</span>
      </div>
      <table v-if="r.activeRuns.length">
        <thead>
          <tr>
            <th>Task</th>
            <th>Step</th>
            <th>Run</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in r.activeRuns" :key="a.runId">
            <td><RouterLink :to="`/tasks/${a.taskId}`">task {{ a.taskId }}</RouterLink></td>
            <td>{{ a.step }}</td>
            <td class="mono sub">{{ a.runId.slice(0, 8) }}</td>
          </tr>
        </tbody>
      </table>
      <div v-else class="sub">No active runs.</div>
    </section>
    <div v-if="runners.length === 0" class="empty card">No runners in factory.yaml.</div>
  </div>
</template>

<style scoped>
.list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: 12px;
}
.runner {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.head h2 {
  margin: 0;
}
.slots {
  display: flex;
  align-items: center;
  gap: 6px;
}
.slot {
  width: 22px;
  height: 10px;
  border-radius: 3px;
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.slot.busy {
  background: var(--accent);
  border-color: var(--accent);
}
</style>
