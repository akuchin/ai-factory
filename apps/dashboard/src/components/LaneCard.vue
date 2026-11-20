<script setup lang="ts">
import { cost, duration, ago, taskWorkMs } from '../format';
import type { LaneCardItem } from '../lanes';

defineProps<{ item: LaneCardItem; now: number }>();
</script>

<template>
  <RouterLink
    :to="`/tasks/${item.task.id}`"
    class="lane-card"
    :class="[item.tone && `tone-${item.tone}`, { 'is-epic': item.epic }]"
  >
    <div class="card-top">
      <span v-if="item.task.kind === 'story'" class="mono story-key">{{ item.task.storyKey }}</span>
      <span v-else class="mono sub">#{{ item.task.issueNumber }}</span>
      <span v-if="item.task.activeRunStartedAt" class="card-live">
        <span class="dot live"></span>{{ duration(taskWorkMs(item.task, now)) }} · {{ cost(item.task.costUsd) }}
      </span>
      <span v-else class="sub small">{{ ago(item.task.updatedAt, now) }}</span>
    </div>
    <div class="card-title">{{ item.task.title }}</div>
    <div v-if="item.wait" class="sub small">{{ item.wait }}</div>
    <div v-if="item.task.activeRunWaitingFor" class="sub small">{{ item.task.activeRunWaitingFor }}</div>
    <div v-if="item.task.prConflictBase">
      <span class="badge bad">Conflict with {{ item.task.prConflictBase }}</span>
    </div>
    <div v-if="item.task.prRound > 0 || item.task.round > 0" class="sub small">
      <template v-if="item.task.prRound > 0">PR round {{ item.task.prRound }}</template
      ><template v-if="item.task.prRound > 0 && item.task.round > 0"> · </template
      ><template v-if="item.task.round > 0">fix round {{ item.task.round }}</template>
    </div>
  </RouterLink>
</template>

<style scoped>
.card-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.lane-card {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
  color: var(--text);
  background: var(--surface);
}
.lane-card:hover {
  text-decoration: none;
  border-color: var(--accent);
}
.is-epic {
  border-style: dashed;
  border-color: var(--epic);
}
.tone-failed {
  border-color: var(--bad);
}
.tone-waits {
  border-color: var(--warn);
}
.story-key {
  color: var(--epic);
  font-weight: 600;
}
.card-title {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.card-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--info);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
