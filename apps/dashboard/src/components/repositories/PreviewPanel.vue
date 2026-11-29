<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { RepositoryPreviewDto } from '@ai-factory/shared';
import { api } from '../../api';
import { useAsyncAction } from '../../composables/useAsyncAction';
import { errorLines } from '../../settings';
import ConflictAlert from '../ConflictAlert.vue';
import DiffView from '../DiffView.vue';

const props = defineProps<{
  load: () => Promise<RepositoryPreviewDto>;
  reload: () => Promise<void>;
  saveLabel: string;
}>();
const emit = defineEmits<{ saved: [] }>();

const { busy, error, run } = useAsyncAction();
const preview = ref<RepositoryPreviewDto | null>(null);
const conflict = ref(false);

const refresh = () =>
  run(async () => {
    preview.value = await props.load();
  });

onMounted(refresh);

const save = () =>
  run(async () => {
    const p = preview.value;
    if (!p || p.text === null) return;
    const answer = await api.saveSettings(p.text, p.hash);
    if (answer.kind === 'conflict') {
      conflict.value = true;
      return;
    }
    if (answer.result.applied) emit('saved');
    else error.value = errorLines(answer.result.errors).join('; ') || 'The settings were not applied.';
  });

const loadNewFile = () =>
  run(async () => {
    await props.reload();
    conflict.value = false;
    preview.value = await props.load();
  });
</script>

<template>
  <div class="flex flex-col gap-3">
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <ConflictAlert v-if="conflict" :busy="busy" @load="loadNewFile" />
    <p v-if="!preview && busy" class="text-muted">Loading…</p>
    <template v-if="preview">
      <UAlert v-if="preview.refused" color="error" variant="subtle" :title="preview.refused.reason">
        <template #description>
          <ul class="list-disc pl-5">
            <li v-for="t in preview.refused.tasks" :key="t.issueUrl">
              <a :href="t.issueUrl" target="_blank" rel="noopener" class="text-primary hover:underline"
                >{{ t.repo }} {{ t.issueKey }}</a
              >
            </li>
          </ul>
        </template>
      </UAlert>
      <ul v-if="preview.errors.length" class="list-disc pl-5 text-error">
        <li v-for="l in errorLines(preview.errors)" :key="l">{{ l }}</li>
      </ul>
      <p v-if="preview.restart.length">Needs a restart: <code v-for="k in preview.restart" :key="k">{{ k }} </code></p>
      <p v-if="preview.missingEnv.length">
        Variables not set (set them and restart the factory):
        <code v-for="k in preview.missingEnv" :key="k">{{ k }} </code>
      </p>
      <DiffView v-if="preview.diff !== null" :patch="preview.diff" />
    </template>
    <div class="flex justify-end">
      <UButton
        :disabled="busy || !preview || preview.text === null || preview.errors.length > 0 || conflict"
        :loading="busy"
        :label="saveLabel"
        @click="save"
      />
    </div>
  </div>
</template>
