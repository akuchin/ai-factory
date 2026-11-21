<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import type { RunDto, Usage } from '@ai-factory/shared';
import { cost } from '../format';
import StateBadge from './StateBadge.vue';
import LogView from './LogView.vue';
import MarkdownBlock from './MarkdownBlock.vue';

defineProps<{ run: RunDto }>();
const emit = defineEmits<{ close: []; usage: [Usage] }>();

const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') emit('close');
};
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <button class="scrim" aria-label="Close the log" tabindex="-1" @click="emit('close')"></button>
  <aside class="drawer" role="dialog" :aria-label="`Log of the run ${run.step}`">
    <header class="drawer-head">
      <div class="drawer-title">
        <b>{{ run.step }}</b>
        <StateBadge :state="run.state" />
        <span class="sub small"
          ><template v-if="run.prRound">PR round {{ run.prRound }} · </template>round {{ run.round }} · attempt
          {{ run.attempt }} · {{ run.runner ?? 'waiting' }} · {{ cost(run.usage.costUsd)
          }}<template v-if="run.model"> · {{ run.model }}</template></span
        >
      </div>
      <button aria-label="Close the log" @click="emit('close')">Close</button>
    </header>
    <p v-if="run.summary" class="small drawer-summary">{{ run.summary }}</p>
    <details v-if="run.evidence" class="evidence">
      <summary>Evidence of this run</summary>
      <MarkdownBlock :text="run.evidence" />
    </details>
    <LogView :key="run.id" fill :run-id="run.id" @usage="(u) => emit('usage', u)" />
  </aside>
</template>

<style scoped>
.scrim {
  position: fixed;
  padding: 0;
  border: 0;
  border-radius: 0;
  cursor: default;
  inset: 0;
  background: rgba(15, 20, 25, 0.35);
  z-index: 20;
}
.drawer {
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(820px, 100vw);
  z-index: 21;
  background: var(--surface);
  border-left: 1px solid var(--border);
  box-shadow: -12px 0 40px rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  box-sizing: border-box;
}
.drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.drawer-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.drawer-summary {
  margin: 0;
}
.evidence summary {
  cursor: pointer;
  font-weight: 600;
}
.evidence {
  max-height: 40vh;
  overflow: auto;
}
</style>
