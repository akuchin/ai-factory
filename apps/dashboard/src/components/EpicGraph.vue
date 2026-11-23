<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import { useResizeObserver } from '@vueuse/core';
import { shortAreas, type EpicStoryDto } from '@ai-factory/shared';
import { useNow } from '../composables/useNow';
import { waitText } from '../epic';
import { type CardTone, type GraphEdge, cardTone, graphEdges, storyChain, storySteps } from '../epic-view';
import { activeMs, stateRow } from '../timeline';
import { cost, duration } from '../format';
import StateBadge from './StateBadge.vue';
import StoryLink from './StoryLink.vue';

const props = defineProps<{ stories: EpicStoryDto[]; repo: string }>();

const now = useNow(30_000);
const markerId = `epic-arrow-${useId()}`;
const columns = computed(() => storySteps(props.stories));
const edges = computed(() => graphEdges(props.stories));

const hovered = ref<string | null>(null);
const chain = computed(() => (hovered.value ? storyChain(hovered.value, props.stories) : null));
const faded = (key: string) => !!chain.value && !chain.value.has(key);
const edgeFaded = (e: GraphEdge) => !!chain.value && !(chain.value.has(e.from) && chain.value.has(e.to));

const TONE: Record<CardTone, { icon: string; iconClass: string; card: string }> = {
  done: { icon: 'i-lucide-circle-check', iconClass: 'text-success', card: 'border-default' },
  skipped: { icon: 'i-lucide-circle-slash', iconClass: 'text-muted', card: 'border-default opacity-75' },
  live: {
    icon: 'i-lucide-loader-circle',
    iconClass: 'text-info animate-spin',
    card: 'border-info ring-3 ring-info/15',
  },
  person: { icon: 'i-lucide-circle-alert', iconClass: 'text-warning', card: 'border-warning bg-warning/5' },
  ended: { icon: 'i-lucide-circle-x', iconClass: 'text-error', card: 'border-error/60' },
  idle: {
    icon: 'i-lucide-circle-dashed',
    iconClass: 'text-dimmed',
    card: 'border-dashed border-accented bg-elevated/40',
  },
};
const tone = (s: EpicStoryDto) => TONE[cardTone(s)];

const spent = (s: EpicStoryDto) => {
  const ms = activeMs(stateRow(s.key, s.history, false, now.value));
  return ms === null ? null : duration(ms);
};

const note = (s: EpicStoryDto) => {
  if (s.state || s.skipped) return null;
  const open = s.dependsOn.filter((d) => {
    const dep = props.stories.find((x) => x.key === d);
    return !dep || !(dep.skipped || dep.state === 'merged');
  });
  return open.length ? `after ${open.join(', ')}` : waitText(s, props.stories);
};

const stepLabel = (i: number) => {
  const n = columns.value[i]?.length ?? 0;
  return n > 1 ? `Step ${i + 1} · ${n} in parallel` : `Step ${i + 1}`;
};

const inner = ref<HTMLElement | null>(null);
const cards = new Map<string, HTMLElement>();
const setCard = (key: string, el: unknown) => {
  if (el instanceof HTMLElement) cards.set(key, el);
  else cards.delete(key);
};

interface DrawnEdge extends GraphEdge {
  d: string;
  mid: { x: number; y: number };
}
const drawn = ref<DrawnEdge[]>([]);

function measure() {
  const box = inner.value?.getBoundingClientRect();
  if (!box) return;
  drawn.value = edges.value.flatMap((e) => {
    const a = cards.get(e.from)?.getBoundingClientRect();
    const b = cards.get(e.to)?.getBoundingClientRect();
    if (!a || !b) return [];
    if (b.left >= a.right - 1) {
      const x1 = a.right - box.left;
      const y1 = a.top + a.height / 2 - box.top;
      const x2 = b.left - box.left - 3;
      const y2 = b.top + b.height / 2 - box.top;
      const dx = (x2 - x1) / 2;
      return [
        {
          ...e,
          d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
          mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
        },
      ];
    }
    const down = b.top >= a.bottom;
    const x1 = a.left + a.width / 2 - box.left;
    const y1 = (down ? a.bottom : a.top) - box.top;
    const x2 = b.left + b.width / 2 - box.left;
    const y2 = (down ? b.top - 3 : b.bottom + 3) - box.top;
    return [{ ...e, d: `M ${x1} ${y1} L ${x2} ${y2}`, mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 } }];
  });
}

onMounted(measure);
useResizeObserver(inner, measure);
watch(
  () => props.stories,
  () => nextTick(measure),
  { deep: true },
);

const EDGE_CLASS: Record<GraphEdge['kind'], string> = {
  done: 'stroke-(--ui-border-accented)',
  open: 'stroke-(--ui-border)',
  area: 'stroke-(--ui-warning) [stroke-dasharray:5_4]',
};
</script>

<template>
  <div class="overflow-x-auto py-1">
    <div ref="inner" class="relative inline-flex min-w-full gap-14 px-0.5 pb-1">
      <svg class="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden="true">
        <defs>
          <marker :id="markerId" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 L8 4 L0 8 Z" class="fill-(--ui-border-accented)" />
          </marker>
          <marker
            :id="`${markerId}-area`"
            viewBox="0 0 8 8"
            refX="6"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0 0 L8 4 L0 8 Z" class="fill-(--ui-warning)" />
          </marker>
        </defs>
        <path
          v-for="e in drawn"
          :key="`${e.from}-${e.to}-${e.kind}`"
          :d="e.d"
          fill="none"
          stroke-width="1.75"
          class="transition-opacity"
          :class="[EDGE_CLASS[e.kind], { 'opacity-20': edgeFaded(e) }]"
          :marker-end="`url(#${e.kind === 'area' ? `${markerId}-area` : markerId})`"
        />
      </svg>
      <div
        v-for="e in drawn.filter((x) => x.kind === 'area')"
        :key="`label-${e.from}-${e.to}`"
        class="pointer-events-none absolute -translate-y-1/2 rounded bg-default px-1 font-mono text-[11px] text-warning"
        :style="{ left: `${e.mid.x + 6}px`, top: `${e.mid.y}px` }"
      >
        {{ shortAreas(e.areas ?? []) }}
      </div>

      <div v-for="(column, i) in columns" :key="i" class="relative flex w-60 shrink-0 flex-col gap-2">
        <div class="text-[11px] font-semibold tracking-wide text-muted uppercase">{{ stepLabel(i) }}</div>
        <div class="flex flex-1 flex-col justify-center gap-5">
          <div
            v-for="s in column"
            :key="s.key"
            :ref="(el) => setCard(s.key, el)"
            role="group"
            :aria-label="s.key"
            class="flex min-h-28 flex-col gap-1.5 rounded-lg border bg-default p-3 transition-opacity"
            :class="[tone(s).card, { 'opacity-35': faded(s.key) }]"
            @mouseenter="hovered = s.key"
            @mouseleave="hovered = null"
            @focusin="hovered = s.key"
            @focusout="hovered = null"
          >
            <div class="flex items-center gap-1.5">
              <UIcon :name="tone(s).icon" class="size-4 shrink-0" :class="tone(s).iconClass" />
              <UTooltip :text="s.areas.length ? `Areas: ${s.areas.join(', ')}` : 'No areas'">
                <RouterLink
                  v-if="s.taskId"
                  :to="`/tasks/${s.taskId}`"
                  class="truncate font-mono text-xs font-semibold text-highlighted hover:text-primary hover:underline"
                  >{{
                    s.key
                  }}</RouterLink
                >
                <span v-else class="truncate font-mono text-xs font-semibold text-toned">{{ s.key }}</span>
              </UTooltip>
              <span class="ml-auto shrink-0">
                <UBadge v-if="s.skipped" color="neutral" variant="subtle" label="Skipped" />
                <StoryLink v-else-if="s.state" :story="s" :repo="repo"><StateBadge :state="s.state" /></StoryLink>
                <UBadge v-else color="neutral" variant="outline" label="Not started" />
              </span>
            </div>
            <p class="line-clamp-2 text-[13px] leading-snug text-toned" :title="s.title">{{ s.title }}</p>
            <div class="mt-auto flex items-center gap-3 text-xs text-muted tabular-nums">
              <span v-if="s.costUsd">{{ cost(s.costUsd) }}</span>
              <span v-if="spent(s)">{{ spent(s) }}</span>
              <span v-if="note(s)" class="truncate" :class="{ 'text-warning': note(s)?.startsWith('area') }">{{
                note(s)
              }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
