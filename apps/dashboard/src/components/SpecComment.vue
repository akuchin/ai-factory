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
  translations?: Translations | null;
  lang: SpecLang;
}>();
defineEmits<{ remove: []; resolve: [] }>();

const stateTone: Record<SpecCommentState, string> = { open: 'warn', answered: 'info', resolved: 'ok' };
</script>

<template>
  <div :id="`comment-${comment.id}`" class="comment">
    <div><b>{{ comment.author }}</b> · <span class="sub">{{ time(comment.createdAt) }}</span></div>
    <div class="body">{{ commentBody(comment, lang) }}</div>
    <div v-if="comment.reply" class="agent-reply">
      ↳ <b>agent</b> (v{{ comment.replyVersion }}): {{ translated(comment.reply, translations ?? null) }}
    </div>
    <div class="row">
      <span class="badge" :class="stateTone[comment.state]">{{ comment.state }}</span>
      <span v-if="!comment.translated" class="badge warn">not translated</span>
      <button v-if="canRemove" class="small-btn" :disabled="busy" @click="$emit('remove')">Remove</button>
      <button v-if="canResolve" class="small-btn" :disabled="busy" @click="$emit('resolve')">Resolve</button>
    </div>
  </div>
</template>

<style scoped>
.comment {
  margin: 6px 0 4px 12px;
  padding: 6px 10px;
  border-radius: var(--radius);
  background: var(--surface);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.body {
  white-space: pre-wrap;
}
.agent-reply {
  white-space: pre-wrap;
  color: var(--muted);
}
</style>
