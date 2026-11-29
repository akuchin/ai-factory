<script setup lang="ts">
import type { SpecCommentDto, SpecCommentState } from '@ai-factory/shared';
import { time } from '../format';
import { commentBody, translated, type Translations } from '../translation';

import type { SpecLang } from '../storage';

defineProps<{
  comment: SpecCommentDto;
  canRemove: boolean;
  canResolve: boolean;
  busy: boolean;
  removing?: boolean;
  resolving?: boolean;
  translations?: Translations | null;
  lang: SpecLang;
}>();
defineEmits<{ remove: []; resolve: [] }>();

const STATE_COLOR: Record<SpecCommentState, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  answered: 'info',
  resolved: 'success',
};
</script>

<template>
  <div
    :id="`comment-${comment.id}`"
    class="mt-1.5 mb-1 ml-3 flex flex-col gap-1 border border-default bg-default px-2.5 py-1.5 github:rounded-md"
  >
    <div><b>{{ comment.author }}</b> · <span class="text-muted">{{ time(comment.createdAt) }}</span></div>
    <div class="whitespace-pre-wrap">{{ commentBody(comment, lang) }}</div>
    <div v-if="comment.reply" class="whitespace-pre-wrap text-muted">
      ↳ <b>agent</b> (v{{ comment.replyVersion }}): {{ translated(comment.reply, translations ?? null) }}
    </div>
    <div class="flex flex-wrap items-center gap-1.5">
      <UBadge :color="STATE_COLOR[comment.state]" variant="subtle" :label="comment.state" />
      <UBadge v-if="!comment.translated" color="warning" variant="subtle" label="not translated" />
      <UButton
        v-if="canRemove"
        size="xs"
        color="neutral"
        variant="outline"
        label="Remove"
        :disabled="busy"
        :loading="removing"
        @click="$emit('remove')"
      />
      <UButton
        v-if="canResolve"
        size="xs"
        color="neutral"
        variant="outline"
        label="Resolve"
        :disabled="busy"
        :loading="resolving"
        @click="$emit('resolve')"
      />
    </div>
  </div>
</template>
