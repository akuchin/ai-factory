<script setup lang="ts">
import type { CommentComposerState } from '../composables/useCommentComposer';

defineProps<{
  composer: CommentComposerState;
  placeholder: string;
  busy: boolean;
  saving: boolean;
  cancellable?: boolean;
}>();
defineEmits<{ cancel: [] }>();
</script>

<template>
  <div class="mt-1.5 mb-1 flex flex-col gap-1.5">
    <UTextarea
      v-model="composer.draft"
      :rows="3"
      :readonly="!!composer.staged"
      :placeholder="placeholder"
      class="w-full"
      @keydown.meta.enter="composer.add()"
    />
    <div v-if="composer.staged" class="flex flex-col gap-1.5">
      <template v-if="'english' in composer.staged">
        <div class="text-xs text-muted">English text for the agent. Check it and correct it.</div>
        <UTextarea v-model="composer.staged.english" :rows="3" class="w-full" />
      </template>
      <UAlert v-else color="error" variant="subtle" :title="composer.staged.error" />
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="'english' in composer.staged"
          label="Save"
          :disabled="busy || !composer.staged.english.trim()"
          :loading="saving"
          @click="composer.saveStaged()"
        />
        <UButton v-else label="Save untranslated" :disabled="busy" :loading="saving" @click="composer.saveStaged()" />
        <UButton color="neutral" variant="outline" label="Back" @click="composer.unstage()" />
      </div>
    </div>
    <div v-else class="flex flex-wrap items-center gap-2">
      <UButton
        label="Add comment"
        :disabled="busy || composer.translating || !composer.draft.trim()"
        :loading="composer.translating || saving"
        @click="composer.add()"
      />
      <UButton v-if="cancellable" color="neutral" variant="outline" label="Cancel" @click="$emit('cancel')" />
      <span class="flex items-center gap-0.5"><UKbd value="⌘" /><UKbd value="Enter" /></span>
    </div>
  </div>
</template>
