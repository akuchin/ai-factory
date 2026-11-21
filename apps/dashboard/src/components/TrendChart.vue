<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import { useElementSize } from '@vueuse/core';
import type { LeadTrendPoint } from '@ai-factory/shared';
import { date, duration } from '../format';

const props = defineProps<{ points: LeadTrendPoint[]; bucketDays: number }>();

const SERIES = [
  { key: 'toPrMs', label: 'Label → PR ready', color: 'var(--viz-1)' },
  { key: 'prWaitMs', label: 'PR ready → merge', color: 'var(--viz-2)' },
] as const;

const MIN = 60_000;
const HOUR = 60 * MIN;
const STEPS = [MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR];
const HEIGHT = 200;
const PAD = { top: 12, right: 12, bottom: 24, left: 52 };

const root = useTemplateRef<HTMLElement>('root');
const { width } = useElementSize(root);
const hover = ref<number | null>(null);

const plotW = computed(() => Math.max(0, width.value - PAD.left - PAD.right));
const plotH = HEIGHT - PAD.top - PAD.bottom;

const maxValue = computed(() => Math.max(0, ...props.points.flatMap((p) => SERIES.map((s) => p[s.key] ?? 0))));
const yStep = computed(
  () => STEPS.find((s) => maxValue.value / s <= 4) ?? Math.ceil(maxValue.value / 4 / (24 * HOUR)) * 24 * HOUR,
);
const yMax = computed(() => Math.max(yStep.value, Math.ceil(maxValue.value / yStep.value) * yStep.value));
const yTicks = computed(() =>
  Array.from({ length: Math.round(yMax.value / yStep.value) + 1 }, (_, i) => i * yStep.value),
);

const x = (i: number) =>
  PAD.left + (props.points.length === 1 ? plotW.value / 2 : (i / (props.points.length - 1)) * plotW.value);
const y = (v: number) => PAD.top + plotH - (v / yMax.value) * plotH;

/** A bucket with no merge breaks the line: it has no median. */
function segments(key: (typeof SERIES)[number]['key']): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  props.points.forEach((p, i) => {
    const v = p[key];
    if (v === null) {
      if (cur.length) out.push(cur.join(' '));
      cur = [];
    } else cur.push(`${cur.length ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}
const lonely = (key: (typeof SERIES)[number]['key'], i: number) =>
  props.points[i]?.[key] !== null && props.points[i - 1]?.[key] == null && props.points[i + 1]?.[key] == null;

function anchor(i: number) {
  if (i === 0) return 'start';
  return i === props.points.length - 1 ? 'end' : 'middle';
}
const xLabelEvery = computed(() => Math.max(1, Math.ceil(props.points.length / Math.max(1, plotW.value / 80))));

function onMove(e: PointerEvent) {
  const el = root.value;
  if (!el || props.points.length === 0) return;
  const px = e.clientX - el.getBoundingClientRect().left - PAD.left;
  const i = props.points.length === 1 ? 0 : Math.round((px / plotW.value) * (props.points.length - 1));
  hover.value = Math.min(props.points.length - 1, Math.max(0, i));
}
const hovered = computed(() => (hover.value === null ? null : props.points[hover.value]));
const bucketEnd = (p: LeadTrendPoint) => new Date(Date.parse(p.start) + (props.bucketDays - 1) * 86_400_000);
const bucketLabel = (p: LeadTrendPoint) =>
  props.bucketDays === 1 ? date(p.start) : `${date(p.start)} – ${date(bucketEnd(p).toISOString())}`;
const tipLeft = computed(() => (hover.value === null ? 0 : Math.min(Math.max(x(hover.value), 90), width.value - 90)));
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-hidden="true">
      <span v-for="s in SERIES" :key="s.key" class="flex items-center gap-1.5">
        <span class="h-0.5 w-3.5 rounded-full" :style="{ background: s.color }" />{{ s.label }}
      </span>
    </div>
    <div ref="root" class="relative" @pointermove="onMove" @pointerleave="hover = null">
      <svg :width="width" :height="HEIGHT" role="img" class="block">
        <title>Median lead time parts by {{ bucketDays === 1 ? 'day' : `${bucketDays} days` }}</title>
        <g class="text-[11px]">
          <template v-for="t in yTicks" :key="t">
            <line :x1="PAD.left" :x2="PAD.left + plotW" :y1="y(t)" :y2="y(t)" class="stroke-(--ui-border)" />
            <text
              :x="PAD.left - 6"
              :y="y(t)"
              text-anchor="end"
              dominant-baseline="middle"
              class="fill-(--ui-text-muted)"
            >
              {{ t === 0 ? '0' : duration(t) }}
            </text>
          </template>
          <template v-for="(p, i) in points" :key="p.start">
            <text
              v-if="i % xLabelEvery === 0"
              :x="x(i)"
              :y="HEIGHT - 6"
              :text-anchor="anchor(i)"
              class="fill-(--ui-text-muted)"
            >
              {{ new Date(p.start).toLocaleDateString([], { month: 'short', day: 'numeric' }) }}
            </text>
          </template>
        </g>
        <line
          v-if="hover !== null"
          :x1="x(hover)"
          :x2="x(hover)"
          :y1="PAD.top"
          :y2="PAD.top + plotH"
          class="stroke-(--ui-border-accented)"
        />
        <g v-for="s in SERIES" :key="s.key">
          <path
            v-for="(d, j) in segments(s.key)"
            :key="j"
            :d="d"
            fill="none"
            :stroke="s.color"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <template v-for="(p, i) in points" :key="p.start">
            <circle
              v-if="p[s.key] !== null && (hover === i || lonely(s.key, i))"
              :cx="x(i)"
              :cy="y(p[s.key] ?? 0)"
              r="4"
              :fill="s.color"
              stroke="var(--ui-bg)"
              stroke-width="2"
            />
          </template>
        </g>
      </svg>
      <div
        v-if="hovered"
        class="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md border border-default bg-default px-2.5 py-1.5 text-xs shadow-md"
        :style="{ left: `${tipLeft}px` }"
      >
        <div class="font-semibold">{{ bucketLabel(hovered) }}</div>
        <div class="text-muted">{{ hovered.count }} merged</div>
        <div v-for="s in SERIES" :key="s.key" class="flex items-center gap-1.5 tabular-nums">
          <span class="size-2 rounded-full" :style="{ background: s.color }" />
          <span class="text-muted">{{ s.label }}</span>
          <span class="ml-auto pl-3 font-semibold">{{
            hovered[s.key] === null ? '—' : duration(hovered[s.key] ?? 0)
          }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
