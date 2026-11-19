<script setup lang="ts">
import { reactive } from 'vue';
import {
  LANE_COLUMNS,
  collapsedLine,
  epicSegments,
  laneBranch,
  laneChip,
  laneCost,
  visibleCards,
  type ColumnId,
  type Lane,
} from '../lanes';
import { epicSummary } from '../epic';
import { ago, cost, countOrDash, dateTime } from '../format';
import LaneCard from './LaneCard.vue';
import EpicToggle from './EpicToggle.vue';

defineProps<{ lane: Lane; open: boolean; now: number }>();
defineEmits<{ toggle: [] }>();

const expanded = reactive(new Set<ColumnId>());
const countOf = (l: Lane, c: ColumnId) => {
  const line = collapsedLine(l);
  return line.kind === 'counts' ? line.counts[c] : 0;
};
const textOf = (l: Lane) => {
  const line = collapsedLine(l);
  return line.kind === 'state' ? line.text : '';
};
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
        <span class="mono sub">{{ epicSummary(lane.all).merged }} / {{ epicSummary(lane.all).total }}</span>
        <span class="lseg-bar">
          <span
            v-for="s in epicSegments(lane.all)"
            :key="s.id"
            class="lseg"
            :class="`lseg-${s.kind}`"
            :title="s.title"
          ></span>
        </span>
        <span class="mono sub">{{ cost(laneCost(lane.epic, lane.all)) }}</span>
        <span class="mono sub">{{ laneBranch(lane.epic) }}</span>
        <span class="sub" :title="dateTime(lane.epic.createdAt)">started {{ ago(lane.epic.createdAt, now) }}</span>
      </template>
      <span v-else class="lane-title">Tasks</span>
    </header>
    <div v-if="lane.kind === 'tasks' || open" class="lane-row">
      <div v-for="c in LANE_COLUMNS" :key="c.id" class="cell">
        <LaneCard
          v-for="item in visibleCards(lane.cells[c.id], expanded.has(c.id)).shown"
          :key="item.task.id"
          :item="item"
          :now="now"
        />
        <button
          v-if="visibleCards(lane.cells[c.id], expanded.has(c.id)).hidden > 0"
          type="button"
          class="lane-more"
          @click="expanded.add(c.id)"
        >
          + {{ visibleCards(lane.cells[c.id], expanded.has(c.id)).hidden }} more
        </button>
      </div>
    </div>
    <div v-else class="lane-row lane-summary">
      <template v-if="collapsedLine(lane).kind === 'counts'">
        <div v-for="c in LANE_COLUMNS" :key="c.id" class="cell mono sub">
          {{ countOrDash(countOf(lane, c.id)) }}
        </div>
      </template>
      <div v-else class="sub state-line">{{ textOf(lane) }}</div>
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
.lseg-bar {
  display: flex;
  gap: 2px;
}
.lseg {
  width: 14px;
  height: 6px;
  border-radius: 2px;
}
.lseg-merged {
  background: var(--ok);
}
.lseg-running {
  background: var(--info);
}
.lseg-failed {
  background: var(--bad);
}
.lseg-queued {
  background: var(--muted);
}
.lseg-ended {
  background: var(--border);
}
.lane-more {
  align-self: flex-start;
  font-size: 12px;
}
.state-line {
  grid-column: 1 / -1;
}
</style>
