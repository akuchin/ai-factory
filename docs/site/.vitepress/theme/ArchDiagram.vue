<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { diagrams } from '../../diagrams';
import { layoutDiagram } from './diagram-layout';

const props = defineProps<{ name: keyof typeof diagrams; alt: string }>();

const view = computed(() => {
  const diagram = diagrams[props.name];
  if (!diagram) {
    throw new Error(`Diagram: unknown name "${props.name}"`);
  }
  return layoutDiagram(diagram);
});

const canvas = ref<HTMLElement>();
const active = ref<string>();
const expanded = ref(false);

const connected = computed(() => {
  const ids = new Set([active.value]);
  for (const edge of view.value.edges) {
    if (edge.from === active.value || edge.to === active.value) {
      ids.add(edge.from).add(edge.to);
    }
  }
  return ids;
});

const isNodeFaded = (id: string) => active.value !== undefined && !connected.value.has(id);
const isEdgeFaded = (edge: { from: string; to: string }) =>
  active.value !== undefined && edge.from !== active.value && edge.to !== active.value;

function followPointer(event: Event) {
  active.value = (event.target as Element).closest<SVGElement>('[data-node]')?.dataset.node;
}

function clearActive() {
  active.value = undefined;
}

function closeOnEscape(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    expanded.value = false;
  }
}

onMounted(() => {
  document.addEventListener('keydown', closeOnEscape);
  canvas.value?.addEventListener('pointerover', followPointer);
  canvas.value?.addEventListener('pointerleave', clearActive);
});
onBeforeUnmount(() => document.removeEventListener('keydown', closeOnEscape));
</script>

<template>
  <figure class="arch-diagram" :class="{ 'is-expanded': expanded }">
    <div ref="canvas" class="arch-canvas" role="img" :aria-label="alt">
      <svg class="arch-drawing" :viewBox="`0 0 ${view.width} ${view.height}`" aria-hidden="true">
        <g v-for="lane in view.lanes" :key="lane.title">
          <rect class="arch-lane" x="1" :y="lane.y" :width="view.width - 2" :height="view.grid.rowHeight" rx="10" />
          <text class="arch-area-title" :x="view.padding" :y="lane.y + 22">{{ lane.title }}</text>
        </g>

        <g v-for="frame in view.frames" :key="frame.title">
          <rect class="arch-frame" :x="frame.x" :y="frame.y" :width="frame.width" :height="frame.height" rx="12" />
          <text class="arch-area-title" text-anchor="end" :x="frame.x + frame.width - 12" :y="frame.y + 15.5">
            {{ frame.title }}
          </text>
        </g>

        <template v-for="node in view.nodes" :key="node.id">
          <g v-if="node.stack" class="arch-node" :class="[`is-${node.kind}`, { 'is-faded': isNodeFaded(node.id) }]">
            <rect
              v-for="shift in [10, 5]"
              :key="shift"
              :x="node.x + shift"
              :y="node.y - shift"
              :width="view.grid.nodeWidth"
              :height="view.grid.nodeHeight"
              rx="9"
            />
          </g>
        </template>

        <g
          v-for="edge in view.edges"
          :key="edge.key"
          class="arch-edge"
          :class="[`is-${edge.style}`, { 'is-faded': isEdgeFaded(edge) }]"
        >
          <path :d="edge.path" />
          <polygon :points="edge.head" />
        </g>

        <g
          v-for="node in view.nodes"
          :key="node.id"
          class="arch-node"
          :class="[`is-${node.kind}`, { 'is-faded': isNodeFaded(node.id) }]"
          :data-node="node.id"
        >
          <rect :x="node.x" :y="node.y" :width="view.grid.nodeWidth" :height="view.grid.nodeHeight" rx="9" />
          <text class="arch-node-title" :x="node.textX" :y="node.titleY">{{ node.title }}</text>
          <text v-for="line in node.lines" :key="line.text" :class="{ 'is-tag': line.tag }" :x="node.textX" :y="line.y">
            {{ line.text }}
          </text>
        </g>

        <template v-for="edge in view.edges" :key="edge.key">
          <g v-if="edge.label" class="arch-label" :class="[`is-${edge.style}`, { 'is-faded': isEdgeFaded(edge) }]">
            <rect :x="edge.label.x" :y="edge.label.y" :width="edge.label.width" :height="edge.label.height" rx="8.5" />
            <text v-for="line in edge.label.lines" :key="line.text" :x="line.x" :y="line.y">{{ line.text }}</text>
          </g>
        </template>

        <g v-for="item in view.legend" :key="item.kind" class="arch-legend" :class="`is-${item.kind}`">
          <rect :x="item.x" :y="item.y - 9" width="14" height="10" rx="3" />
          <text :x="item.x + 20" :y="item.y">{{ item.text }}</text>
        </g>
      </svg>
    </div>
    <figcaption>
      <button type="button" @click="expanded = !expanded">{{ expanded ? 'Close' : 'Full size' }}</button>
    </figcaption>
  </figure>
</template>
