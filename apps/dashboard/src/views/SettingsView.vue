<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import type { SettingsCheckDto, SettingsHistoryItemDto } from '@ai-factory/shared';
import { api } from '../api';
import { isAdmin } from '../auth';
import ConflictAlert from '../components/ConflictAlert.vue';
import DiffView from '../components/DiffView.vue';
import SettingsTabs from '../components/SettingsTabs.vue';
import YamlEditor from '../components/YamlEditor.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useMe } from '../composables/useMe';
import { ago, errorText } from '../format';
import { errorLines } from '../settings';

const me = useMe();
const { busy, error, run, load } = useAsyncAction();

const loadedText = ref('');
const loadedHash = ref('');
const text = ref('');
const history = ref<SettingsHistoryItemDto[]>([]);
const openCopy = ref<{ name: string; text: string } | null>(null);

const report = ref<{ title: string; applied?: boolean; check: SettingsCheckDto } | null>(null);
const confirm = ref<SettingsCheckDto | null>(null);
const notice = ref<string | null>(null);
const conflict = ref(false);
const readOnly = ref(false);
const restartNeeded = ref<string[]>([]);
const fileSchema = ref<Record<string, unknown> | null>(null);

const dirty = computed(() => text.value !== loadedText.value);

async function loadFile() {
  const [file, list, schema] = await Promise.all([
    api.settings(),
    api.settingsHistory(),
    api.settingsSchema().catch(() => null),
  ]);
  fileSchema.value = schema?.file ?? null;
  loadedText.value = file.text;
  loadedHash.value = file.hash;
  readOnly.value = file.readOnly;
  restartNeeded.value = file.restartNeeded;
  text.value = file.text;
  history.value = list;
  conflict.value = false;
}

const loadHistory = () =>
  load(async () => {
    history.value = await api.settingsHistory();
  });

function clearResults() {
  report.value = null;
  confirm.value = null;
  notice.value = null;
}

watch(
  () => isAdmin(me.value),
  (admin) => {
    if (admin) void run(loadFile);
  },
  { immediate: true },
);

const check = () =>
  run(async () => {
    clearResults();
    const c = await api.validateSettings(text.value);
    report.value = { title: 'Check', check: c };
  });

const save = () =>
  run(async () => {
    clearResults();
    if (!dirty.value) {
      notice.value = 'No change';
      return;
    }
    confirm.value = await api.validateSettings(text.value);
  });

const confirmSave = () =>
  run(async () => {
    const answer = await api.saveSettings(text.value, loadedHash.value);
    confirm.value = null;
    if (answer.kind === 'error') {
      error.value = answer.message;
      return;
    }
    if (answer.kind === 'conflict') {
      conflict.value = true;
      return;
    }
    report.value = { title: 'Save', applied: answer.result.applied, check: answer.result };
    if (answer.result.applied) {
      loadedText.value = text.value;
      loadedHash.value = answer.result.hash;
      await loadHistory();
      restartNeeded.value = (await api.settings()).restartNeeded;
    }
  });

const reload = () =>
  run(async () => {
    clearResults();
    const answer = await api.reloadSettings();
    if (answer.kind === 'done')
      report.value = { title: 'Reload', applied: answer.result.applied, check: answer.result };
    await loadFile();
  });

const loadNewFile = () =>
  run(async () => {
    clearResults();
    await loadFile();
  });

const openHistory = (name: string) =>
  run(async () => {
    openCopy.value = await api.settingsHistoryFile(name);
  });

function copyToEditor() {
  if (!openCopy.value) return;
  text.value = openCopy.value.text;
  openCopy.value = null;
  clearResults();
}

const copyResult = ref<string | null>(null);
const copy = () =>
  run(async () => {
    copyResult.value = null;
    try {
      await navigator.clipboard.writeText(text.value);
      copyResult.value = 'Copied';
    } catch (err) {
      copyResult.value = `Not copied: ${errorText(err)}`;
    }
  });

const leaveText = 'The text in the editor is not saved. Leave the page?';
onBeforeRouteLeave(() => readOnly.value || !dirty.value || window.confirm(leaveText));
const warnUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value && !readOnly.value) e.preventDefault();
};
window.addEventListener('beforeunload', warnUnload);
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnUnload));
</script>

<template>
  <h1 class="mb-4 text-xl font-semibold">Settings</h1>
  <SettingsTabs />
  <p v-if="me === null" class="text-muted">Loading…</p>
  <UEmpty
    v-else-if="!isAdmin(me)"
    icon="i-lucide-lock"
    title="Only an admin can change the settings."
    variant="outline"
  />
  <template v-else>
    <p class="mb-3 text-muted">
      The text of <code>factory.yaml</code>. A check changes nothing. A save applies the change with no restart, except
      the keys that need one.
    </p>
    <UAlert
      v-if="restartNeeded.length"
      color="warning"
      variant="subtle"
      :title="`Restart needed: ${restartNeeded.join(', ')}`"
      class="mb-3"
    />
    <UAlert
      v-if="readOnly"
      color="neutral"
      variant="subtle"
      title="The configuration is read only. Change factory.config in the Helm values or the ConfigMap. The factory applies the new file in about one minute."
      class="mb-3"
    />
    <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-3" />
    <ConflictAlert v-if="conflict" :busy="busy" class="mb-3" @load="loadNewFile" />
    <YamlEditor v-model="text" :schema="fileSchema ?? undefined" />
    <div class="my-2.5 flex flex-wrap items-center gap-2">
      <UButton color="neutral" variant="outline" :disabled="busy" label="Check" @click="check" />
      <UButton v-if="!readOnly" :disabled="busy" label="Save and apply" @click="save" />
      <UButton v-else color="neutral" variant="outline" label="Copy" @click="copy" />
      <span v-if="copyResult" class="text-muted">{{ copyResult }}</span>
      <UButton color="neutral" variant="outline" :disabled="busy" label="Reload from file" @click="reload" />
      <UBadge v-if="dirty && !readOnly" color="warning" variant="subtle" label="Not saved" />
    </div>
    <p v-if="notice" class="text-muted">{{ notice }}</p>

    <UCard v-if="report" class="mt-3" :ui="{ body: 'flex flex-col gap-2 sm:p-4' }">
      <h2 class="flex items-center gap-2 text-[15px] font-semibold">
        {{ report.title }}
        <UBadge
          v-if="report.applied !== undefined"
          :color="report.applied ? 'success' : 'error'"
          variant="subtle"
          :label="report.applied ? 'applied' : 'not applied'"
        />
      </h2>
      <p v-if="report.check.errors.length === 0" class="text-muted">No errors</p>
      <ul v-else class="list-disc pl-5 text-error">
        <li v-for="l in errorLines(report.check.errors)" :key="l">{{ l }}</li>
      </ul>
      <p v-if="report.check.changed.length">
        Changed: <code v-for="k in report.check.changed" :key="k">{{ k }} </code>
      </p>
      <p v-if="report.check.restart.length">
        Needs a restart: <code v-for="k in report.check.restart" :key="k">{{ k }} </code>
      </p>
      <p v-if="report.check.missingEnv.length">
        Variables not set: <code v-for="k in report.check.missingEnv" :key="k">{{ k }} </code>
      </p>
    </UCard>

    <UModal
      :open="confirm !== null"
      title="Confirm the save"
      :dismissible="!busy"
      :ui="{ content: 'sm:max-w-3xl', footer: 'justify-end' }"
      @update:open="(open: boolean) => !open && (confirm = null)"
    >
      <template #body>
        <template v-if="confirm">
          <ul v-if="confirm.errors.length" class="mb-3 list-disc pl-5 text-error">
            <li v-for="l in errorLines(confirm.errors)" :key="l">{{ l }}</li>
          </ul>
          <p v-if="confirm.restart.length" class="mb-3">
            Needs a restart: <code v-for="k in confirm.restart" :key="k">{{ k }} </code>
          </p>
          <DiffView :before="loadedText" :after="text" />
        </template>
      </template>
      <template #footer>
        <UButton
          :disabled="busy || (confirm?.errors.length ?? 0) > 0"
          :loading="busy"
          label="Confirm and save"
          @click="confirmSave"
        />
        <UButton color="neutral" variant="outline" :disabled="busy" label="Cancel" @click="confirm = null" />
      </template>
    </UModal>

    <UCard v-if="!readOnly" class="mt-3" :ui="{ body: 'flex flex-col gap-2 sm:p-4' }">
      <h2 class="text-[15px] font-semibold">Saved copies</h2>
      <p v-if="history.length === 0" class="text-muted">No copies yet.</p>
      <ul v-else class="grid gap-1.5">
        <li v-for="h in history" :key="h.name" class="flex items-center gap-3">
          <UTooltip :text="h.time">
            <span>{{ ago(h.time) }}</span>
          </UTooltip>
          <span class="text-muted">{{ h.size }} bytes</span>
          <UButton
            size="xs"
            color="neutral"
            variant="outline"
            :disabled="busy"
            label="Open"
            @click="openHistory(h.name)"
          />
        </li>
      </ul>
      <template v-if="openCopy">
        <h3 class="mt-2 font-semibold">{{ openCopy.name }}</h3>
        <YamlEditor :key="openCopy.name" :model-value="openCopy.text" read-only />
        <div class="flex flex-wrap items-center gap-2">
          <UButton color="neutral" variant="outline" :disabled="busy" label="Load into editor" @click="copyToEditor" />
          <UButton color="neutral" variant="ghost" :disabled="busy" label="Close" @click="openCopy = null" />
        </div>
      </template>
    </UCard>
  </template>
</template>
