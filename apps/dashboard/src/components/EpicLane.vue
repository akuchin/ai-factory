<script setup lang="ts">
import { LANE_COLUMNS, laneChip, type Lane } from '../lanes';
import LaneCard from './LaneCard.vue';
import EpicToggle from './EpicToggle.vue';

defineProps<{ lane: Lane; open: boolean; now: number }>();
defineEmits<{ toggle: [] }>();
</script>

<template>
  <section class="epic-lane" :class="lane.kind === 'epic' ? 'epic-lane-epic' : 'lane-tasks'">
    <header class="lane-head">
      <template v-if="lane.epic">
        <EpicToggle :open="open" @toggle="$emit('toggle')" />
        <span class="epic-tag">◆ EPIC</span>
        <RouterLink :to="`/tasks/${lane.epic.id}`" class="lane-title">{{ lane.epic.title }}</RouterLink>
        <span class="mono sub">#{{ lane.epic.issueNumber }}</span>
        <span class="badge">{{ laneChip(lane.epic) }}</span>
      </template>
      <span v-else class="lane-title">Tasks</span>
    </header>
    <div v-if="lane.kind === 'tasks' || open" class="lane-row">
      <div v-for="c in LANE_COLUMNS" :key="c.id" class="cell">
        <LaneCard v-for="item in lane.cells[c.id]" :key="item.task.id" :item="item" :now="now" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.epic-lane {
  position: relative;
  border-top: 1px solid var(--border);
  padding: 8px 0;
}
.epic-lane-epic::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -8px;
  width: 3px;
  background: var(--epic);
}
.lane-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.lane-tasks .lane-head {
  background: var(--surface-2);
  border-radius: 6px;
  padding: 4px 8px;
  color: var(--muted);
}
.lane-title {
  font-weight: 600;
  color: inherit;
}
.epic-tag {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--epic);
  background: color-mix(in srgb, var(--epic) 15%, transparent);
  border-radius: 4px;
  padding: 1px 6px;
}
.lane-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(180px, 1fr));
  gap: 12px;
}
.cell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
</style>
