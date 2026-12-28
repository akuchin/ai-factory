<script setup lang="ts">
import { ref, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import type { RunDto, Usage } from '@ai-factory/shared';
import { cost } from '../format';
import StateBadge from './StateBadge.vue';
import AgentIcon from './AgentIcon.vue';
import LogView from './LogView.vue';
import MarkdownBlock from './MarkdownBlock.vue';

const props = defineProps<{ run: RunDto }>();
const emit = defineEmits<{ close: []; usage: [Usage] }>();

const logOpen = ref(false);
watch(
  () => props.run.id,
  () => (logOpen.value = false),
);

useEventListener(window, 'keydown', (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (logOpen.value) {
    logOpen.value = false;
    return;
  }
  // why: a Nuxt UI modal also closes on Esc, and the run must stay open under it.
  if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return;
  emit('close');
});
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 class="text-lg font-semibold text-highlighted">{{ run.step }}</h2>
      <StateBadge :state="run.state" />
      <span class="flex items-center gap-1 text-[13px] text-muted"
        ><template v-if="run.prRound">PR round {{ run.prRound }} · </template>round {{ run.round }} · attempt
        {{ run.attempt }} · {{ run.runner ?? 'waiting' }} · {{ cost(run.usage.costUsd) }} ·
        <AgentIcon :agent="run.agent" /><template v-if="run.model"> {{ run.model }}</template></span
      >
    </div>
    <div class="rounded-md bg-elevated px-3 py-2.5">
      <LogView :key="run.id" v-model:open="logOpen" :run-id="run.id" @usage="(u) => emit('usage', u)" />
    </div>
    <p v-if="run.error" class="text-error">{{ run.error }}</p>
    <p v-if="run.summary">{{ run.summary }}</p>
    <section v-if="run.evidence" class="flex flex-col gap-2">
      <h3 class="font-semibold text-highlighted">Evidence of this run</h3>
      <MarkdownBlock :text="run.evidence" mark-broken-images />
    </section>
  </div>
</template>
