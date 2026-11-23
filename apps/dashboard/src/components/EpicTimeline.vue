<script setup lang="ts">
import { computed } from 'vue';
import { TASK_STATE_INFO, type EpicDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { type Span, type SpanKind, epicTotals, timeScale, timeTicks, timelineRow } from '../epic-view';
import { cost, duration } from '../format';

const props = defineProps<{ epic: EpicDto }>();

const now = useNow(30_000);
const HOUR = 3_600_000;

const epicRow = computed(() => timelineRow('Epic', props.epic.history, true, now.value));
const storyRows = computed(() =>
  [...props.epic.stories, ...props.epic.fixStories].map((s) => ({
    story: s,
    row: timelineRow(s.key, s.history, false, now.value),
  })),
);
const scale = computed(() =>
  timeScale([epicRow.value, ...storyRows.value.map((r) => r.row)], { minBreakMs: HOUR, breakShare: 0.05 }),
);
const ticks = computed(() => (scale.value ? timeTicks(scale.value, 8) : []));
const totals = computed(() => epicTotals(epicRow.value));
const personShare = computed(() =>
  totals.value.wallMs ? Math.round((totals.value.personMs / totals.value.wallMs) * 100) : 0,
);

const pct = (t: number) => `${((scale.value?.x(t) ?? 0) * 100).toFixed(3)}%`;
const widthPct = (from: number, to: number) =>
  `${(((scale.value?.x(to) ?? 0) - (scale.value?.x(from) ?? 0)) * 100).toFixed(3)}%`;
const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const HATCH =
  'repeating-linear-gradient(135deg, color-mix(in oklab, var(--ui-warning) 45%, transparent) 0 4px, color-mix(in oklab, var(--ui-warning) 15%, transparent) 4px 8px)';
const BREAK =
  'repeating-linear-gradient(135deg, color-mix(in oklab, var(--ui-text-muted) 14%, transparent) 0 5px, transparent 5px 10px)';

const SPAN_CLASS: Record<SpanKind, string> = {
  work: 'bg-success text-inverted',
  person: 'text-warning',
  queued: 'bg-accented text-muted',
  stories: 'bg-success/20 text-success',
};
const spanStyle = (s: Span) => ({
  left: pct(s.from),
  width: widthPct(s.from, s.to),
  ...(s.kind === 'person' ? { background: HATCH } : {}),
});
const wide = (s: Span) => (scale.value?.x(s.to) ?? 0) - (scale.value?.x(s.from) ?? 0) > 0.05;
const spanTitle = (s: Span) =>
  `${TASK_STATE_INFO[s.state].title} · ${hhmm(s.from)}–${hhmm(s.to)} · ${duration(s.to - s.from)}`;

const LEGEND: { kind: SpanKind; text: string }[] = [
  { kind: 'work', text: 'agent works' },
  { kind: 'person', text: 'waits for a person' },
  { kind: 'queued', text: 'queued' },
];
</script>

<template>
  <p v-if="!scale" class="py-6 text-center text-muted">This epic has no state history.</p>
  <div v-else class="flex flex-col gap-3 py-1">
    <div class="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-muted">
      <span>wall time <b class="text-highlighted tabular-nums">{{ duration(totals.wallMs) }}</b></span>
      <span v-if="totals.personMs"
        >the epic waited for a person <b class="text-highlighted tabular-nums">{{ duration(totals.personMs) }}</b> ·
        {{ personShare }}%</span
      >
    </div>

    <div class="overflow-x-auto">
      <div class="grid min-w-160 grid-cols-[11rem_1fr] gap-x-4 text-xs">
        <div></div>
        <div class="relative h-5 text-muted">
          <span v-for="t in ticks" :key="t" class="absolute -translate-x-1/2 tabular-nums" :style="{ left: pct(t) }">{{
            hhmm(t)
          }}</span>
          <span
            v-for="b in scale.breaks"
            :key="`break-${b.from}`"
            class="absolute text-center whitespace-nowrap"
            :style="{ left: pct(b.from), width: widthPct(b.from, b.to) }"
            >+{{ duration(b.to - b.from) }}</span
          >
        </div>

        <template v-for="r in [{ story: null, row: epicRow }, ...storyRows]" :key="r.row.key">
          <div class="flex h-9 items-center justify-between gap-2 border-t border-default">
            <span v-if="r.story" class="truncate font-mono font-semibold" :title="r.story.title">{{ r.row.key }}</span>
            <span v-else class="font-semibold text-secondary">Epic</span>
            <span v-if="r.story?.costUsd" class="text-muted tabular-nums">{{ cost(r.story.costUsd) }}</span>
          </div>
          <div class="relative h-9 border-t border-default">
            <div
              v-for="t in ticks"
              :key="t"
              class="absolute inset-y-0 w-px bg-(--ui-border)"
              :style="{ left: pct(t) }"
            ></div>
            <div
              v-for="b in scale.breaks"
              :key="`break-${b.from}`"
              class="absolute inset-y-0"
              :style="{ left: pct(b.from), width: widthPct(b.from, b.to), background: BREAK }"
            ></div>
            <div
              v-for="s in r.row.spans"
              :key="s.from"
              class="absolute top-2 flex h-5 min-w-0.5 items-center overflow-hidden rounded-sm px-1.5 text-[11px] font-medium whitespace-nowrap"
              :class="SPAN_CLASS[s.kind]"
              :style="spanStyle(s)"
              :title="spanTitle(s)"
            >
              <template v-if="wide(s)">{{ duration(s.to - s.from) }}</template>
            </div>
            <div
              v-if="r.row.end"
              class="absolute top-3 size-3 -translate-x-1/2 rounded-full border-2 bg-default"
              :class="r.row.end.state === 'merged' ? 'border-primary' : 'border-muted'"
              :style="{ left: pct(r.row.end.at) }"
              :title="`${TASK_STATE_INFO[r.row.end.state].title} · ${hhmm(r.row.end.at)}`"
            ></div>
          </div>
        </template>
      </div>
    </div>

    <div class="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
      <span v-for="l in LEGEND" :key="l.kind" class="inline-flex items-center gap-1.5">
        <span
          class="inline-block h-2.5 w-4 rounded-sm"
          :class="SPAN_CLASS[l.kind]"
          :style="l.kind === 'person' ? { background: HATCH } : {}"
        ></span>{{ l.text }}
      </span>
      <span class="inline-flex items-center gap-1.5"
        ><span class="inline-block size-2.5 rounded-full border-2 border-primary"></span>merged</span
      >
      <span>A striped column hides a long time with no work.</span>
    </div>
  </div>
</template>
