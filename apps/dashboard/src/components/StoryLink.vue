<script setup lang="ts">
import type { EpicStoryDto } from '@ai-factory/shared';

defineProps<{ story: Pick<EpicStoryDto, 'prUrl' | 'prNumber' | 'mergedSha'>; repo: string }>();
</script>

<template>
  <UTooltip v-if="story.prUrl" :text="`Pull request #${story.prNumber}`">
    <a :href="story.prUrl" target="_blank" rel="noopener" class="inline-flex text-primary hover:text-primary/75">
      <UIcon name="i-lucide-git-pull-request" class="size-4" />
    </a>
  </UTooltip>
  <UTooltip v-else-if="story.mergedSha" :text="`Commit ${story.mergedSha.slice(0, 7)}`">
    <a
      :href="`https://github.com/${repo}/commit/${story.mergedSha}`"
      target="_blank"
      rel="noopener"
      class="inline-flex text-primary hover:text-primary/75"
    >
      <UIcon name="i-lucide-git-merge" class="size-4" />
    </a>
  </UTooltip>
</template>
