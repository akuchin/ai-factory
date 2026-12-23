<script setup lang="ts">
import type { SpecCommentDto } from '@ai-factory/shared';
import { COMMENT_STATE_COLOR } from '../comment-state';
import { translated, type Translations } from '../translation';

defineProps<{
  replies: SpecCommentDto[];
  version: number | undefined;
  inReview: boolean;
  busy: boolean;
  isPending: (name: string) => boolean;
  translations: Translations | null;
}>();
defineEmits<{ resolve: [SpecCommentDto] }>();

const quoteOf = (text: string) =>
  !text ? 'General comment' : (text.split('\n').find((l) => l.trim() && !/^\s*```/.test(l)) ?? text);
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <h3 class="text-[13px] font-semibold text-highlighted">Replies of the agent in v{{ version }}</h3>
    <div
      v-for="c in replies"
      :id="`reply-${c.id}`"
      :key="c.id"
      class="flex flex-col gap-1 border border-default bg-default px-2.5 py-1.5 github:rounded-md"
    >
      <div class="truncate font-mono text-xs text-muted">{{ quoteOf(c.blockText) }}</div>
      <div><b>{{ c.author }}</b> (v{{ c.version }}): {{ c.body }}</div>
      <div class="whitespace-pre-wrap text-muted">↳ <b>agent</b>: {{ translated(c.reply ?? '', translations) }}</div>
      <div class="flex flex-wrap items-center gap-1.5">
        <UBadge :color="COMMENT_STATE_COLOR[c.state]" variant="subtle" :label="c.state" />
        <UButton
          v-if="c.state === 'answered' && inReview"
          size="xs"
          color="neutral"
          variant="outline"
          label="Resolve"
          :disabled="busy"
          :loading="isPending(`resolve:${c.id}`)"
          @click="$emit('resolve', c)"
        />
      </div>
    </div>
  </div>
</template>
