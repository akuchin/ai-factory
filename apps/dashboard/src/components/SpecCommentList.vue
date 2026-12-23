<script setup lang="ts">
import type { SpecCommentDto } from '@ai-factory/shared';
import { canRemoveComment } from '../auth';
import { useMe } from '../composables/useMe';
import type { SpecLang } from '../storage';
import type { Translations } from '../translation';
import SpecComment from './SpecComment.vue';

defineProps<{
  comments: SpecCommentDto[];
  repo: string;
  reviewing: boolean;
  inReview: boolean;
  busy: boolean;
  isPending: (name: string) => boolean;
  translations: Translations | null;
  lang: SpecLang;
}>();
defineEmits<{ remove: [SpecCommentDto]; resolve: [SpecCommentDto] }>();

const me = useMe();
</script>

<template>
  <SpecComment
    v-for="c in comments"
    :key="c.id"
    :comment="c"
    :can-remove="c.state === 'open' && reviewing && canRemoveComment(me, repo, c.mine)"
    :can-resolve="c.state === 'answered' && inReview"
    :busy="busy"
    :removing="isPending(`remove:${c.id}`)"
    :resolving="isPending(`resolve:${c.id}`)"
    :translations="translations"
    :lang="lang"
    @remove="$emit('remove', c)"
    @resolve="$emit('resolve', c)"
  />
</template>
