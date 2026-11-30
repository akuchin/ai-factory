<script setup lang="ts">
import { computed } from 'vue';
import { type EpicStoryDto, shortSha } from '@ai-factory/shared';

const props = defineProps<{ story: Pick<EpicStoryDto, 'prUrl' | 'prNumber' | 'mergedSha'>; repo: string }>();

const target = computed(() => {
  const { mergedSha, prUrl, prNumber } = props.story;
  if (mergedSha)
    return { href: `https://github.com/${props.repo}/commit/${mergedSha}`, text: `Commit ${shortSha(mergedSha)}` };
  if (prUrl) return { href: prUrl, text: `Pull request #${prNumber}` };
  return null;
});
</script>

<template>
  <UTooltip v-if="target" :text="target.text">
    <ULink :to="target.href" target="_blank" raw class="inline-flex hover:opacity-75"><slot /></ULink>
  </UTooltip>
  <slot v-else />
</template>
