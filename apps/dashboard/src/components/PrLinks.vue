<script setup lang="ts">
import { computed } from 'vue';
import type { DropdownMenuItem } from '@nuxt/ui';
import type { TaskDto } from '@ai-factory/shared';

/**
 * All PRs of a task: the PR of the main repository first, then the PRs of the "with" repositories.
 * "buttons": one button. With more than one PR, the button opens a list.
 */
const props = defineProps<{ task: TaskDto; buttons?: boolean }>();

const shortName = (repo: string) => repo.split('/')[1] ?? repo;

const links = computed(() => {
  const t = props.task;
  const many = t.withPrs.length > 0 && (t.prUrl !== null || t.withPrs.length > 1);
  const all: { key: string; url: string; text: string; title: string }[] = [];
  if (t.prUrl && t.prNumber !== null) {
    all.push({
      key: t.repo,
      url: t.prUrl,
      text: many ? `${shortName(t.repo)}#${t.prNumber}` : `#${t.prNumber}`,
      title: `${t.repo}#${t.prNumber}`,
    });
  }
  for (const w of t.withPrs) {
    all.push({ key: w.repo, url: w.url, text: `${shortName(w.repo)}#${w.number}`, title: `${w.repo}#${w.number}` });
  }
  return all;
});
const single = computed(() => (links.value.length === 1 ? links.value[0] : undefined));

const items = computed<DropdownMenuItem[]>(() =>
  links.value.map((l) => ({
    label: l.text,
    description: l.title,
    to: l.url,
    target: '_blank',
    rel: 'noopener',
    trailingIcon: 'i-lucide-external-link',
  })),
);
</script>

<template>
  <template v-if="links.length">
    <template v-if="buttons">
      <UTooltip v-if="single" :text="single.title">
        <UButton
          :to="single.url"
          target="_blank"
          rel="noopener"
          size="xs"
          color="neutral"
          variant="outline"
          trailing-icon="i-lucide-external-link"
          :label="`PR ${single.text}`"
        />
      </UTooltip>
      <UDropdownMenu v-else :items="items" :content="{ align: 'end' }" :ui="{ content: 'min-w-48' }">
        <UButton
          size="xs"
          color="neutral"
          variant="outline"
          trailing-icon="i-lucide-chevron-down"
          :label="`${links.length} PRs`"
        />
      </UDropdownMenu>
    </template>
    <span v-else class="inline-flex flex-wrap gap-x-2.5 gap-y-1">
      <UTooltip v-for="l in links" :key="l.key" :text="l.title">
        <a
          :href="l.url"
          target="_blank"
          rel="noopener"
          class="inline-flex items-center gap-0.5 text-primary hover:underline"
        >
          {{ l.text }}<UIcon name="i-lucide-external-link" class="size-3" />
        </a>
      </UTooltip>
    </span>
  </template>
</template>
