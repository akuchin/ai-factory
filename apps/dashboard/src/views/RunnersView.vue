<script setup lang="ts">
import { ref, watch } from 'vue';
import type { TableColumn } from '@nuxt/ui';
import type { RunnerDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useNow } from '../composables/useNow';
import { ago, powerColor } from '../format';

type ActiveRun = RunnerDto['activeRuns'][number];

const runners = ref<RunnerDto[]>([]);
const { error, load } = useAsyncAction();
const now = useNow(10000);

const runColumns: TableColumn<ActiveRun>[] = [
  { accessorKey: 'taskId', header: 'Task' },
  { accessorKey: 'step', header: 'Step' },
  { accessorKey: 'runId', header: 'Run' },
];

const refresh = () =>
  load(async () => {
    runners.value = await api.runners();
  });
useChanges(['runners', 'tasks'], refresh);
watch(now, () => void refresh());
</script>

<template>
  <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
    <h1 class="text-xl font-semibold">Runners</h1>
    <span class="text-muted">A runner executes agent runs. One run uses one slot.</span>
  </div>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <div class="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-3">
    <UCard v-for="r in runners" :key="r.name" :ui="{ body: 'flex flex-col gap-2.5 sm:p-4' }">
      <div class="flex flex-wrap items-center gap-2">
        <span class="mr-auto text-[15px] font-semibold">{{ r.name }}</span>
        <UBadge :color="r.state === 'online' ? 'success' : 'error'" variant="subtle" :label="r.state" />
        <UBadge v-if="r.power" :color="powerColor(r.power.state)" variant="subtle" :label="r.power.state" />
        <UBadge v-if="r.disk?.low" color="error" variant="subtle" label="low disk space" />
      </div>
      <div v-if="r.power" class="text-muted">
        last start {{ ago(r.power.lastStartedAt, now) }} · last stop {{ ago(r.power.lastStoppedAt, now) }}
      </div>
      <div class="flex flex-wrap items-center gap-1.5 text-muted">
        labels
        <UBadge v-for="l in new Set([r.name, ...r.labels])" :key="l" color="neutral" variant="soft" :label="l" />
      </div>
      <div class="text-muted">
        type <code>{{ r.type }}</code> · host <code>{{ r.host }}</code> · last seen {{ ago(r.lastSeenAt, now) }}
        <template v-if="r.disk"> · disk {{ r.disk.freePercent }}% free</template>
      </div>
      <div class="flex items-center gap-3" :aria-label="`${r.busy} of ${r.slots} slots busy`">
        <div class="flex w-32 gap-[3px]">
          <span
            v-for="i in r.slots"
            :key="i"
            class="h-2 flex-1 rounded-[2px]"
            :class="i <= r.busy ? 'bg-primary' : 'bg-accented'"
          ></span>
        </div>
        <span class="text-muted">{{ r.busy }} / {{ r.slots }} slots busy</span>
      </div>
      <UTable v-if="r.activeRuns.length" :data="r.activeRuns" :columns="runColumns">
        <template #taskId-cell="{ row }">
          <RouterLink :to="`/tasks/${row.original.taskId}`">task {{ row.original.taskId }}</RouterLink>
        </template>
        <template #runId-cell="{ row }">
          <span class="font-mono text-muted">{{ row.original.runId.slice(0, 8) }}</span>
        </template>
      </UTable>
      <div v-else class="text-muted">No active runs.</div>
    </UCard>
  </div>
  <UEmpty
    v-if="runners.length === 0"
    icon="i-lucide-server-off"
    title="No runners in factory.yaml."
    variant="outline"
  />
</template>
