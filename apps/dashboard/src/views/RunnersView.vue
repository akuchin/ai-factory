<script setup lang="ts">
import { ref, watch } from 'vue';
import type { RunnerDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useNow } from '../composables/useNow';
import { ago, powerBadgeClass } from '../format';

const runners = ref<RunnerDto[]>([]);
const { error, load } = useAsyncAction();
const now = useNow(10000);

const refresh = () =>
  load(async () => {
    runners.value = await api.runners();
  });
useChanges(['runners', 'tasks'], refresh);
// The online state depends on the time of the last heartbeat, so reload it regularly.
watch(now, () => void refresh());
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
        <span v-if="r.power" class="badge" :class="powerBadgeClass(r.power.state)"
          ><span class="dot"></span>{{ r.power.state }}</span
        >
      </div>
      <div v-if="r.power" class="sub">
        last start {{ ago(r.power.lastStartedAt, now) }} · last stop {{ ago(r.power.lastStoppedAt, now) }}
      </div>
      <div class="sub">
        labels
        <template v-if="r.labels.length"
          ><code v-for="l in r.labels" :key="l" class="runner-label">{{ l }}</code></template
        >
        <template v-else>none</template>
        · the name <code>{{ r.name }}</code> is also a label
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
