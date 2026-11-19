<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import type { SettingsCheckDto, SettingsHistoryItemDto } from '@ai-factory/shared';
import { api } from '../api';
import { isAdmin } from '../auth';
import YamlEditor from '../components/YamlEditor.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useMe } from '../composables/useMe';
import { ago } from '../format';
import { diffRows, errorLines } from '../settings';

const me = useMe();
const { busy, error, run, load } = useAsyncAction();

const loadedText = ref('');
const loadedHash = ref('');
const text = ref('');
const history = ref<SettingsHistoryItemDto[]>([]);
const openCopy = ref<{ name: string; text: string } | null>(null);

// `title` names the action that gave the result.
const report = ref<{ title: string; applied?: boolean; check: SettingsCheckDto } | null>(null);
const confirm = ref<SettingsCheckDto | null>(null);
const notice = ref<string | null>(null);
const conflict = ref(false);

const dirty = computed(() => text.value !== loadedText.value);
const rows = computed(() => (confirm.value ? diffRows(loadedText.value, text.value) : []));

async function loadFile() {
  const [file, list] = await Promise.all([api.settings(), api.settingsHistory()]);
  loadedText.value = file.text;
  loadedHash.value = file.hash;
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
    if (answer.kind === 'conflict') {
      conflict.value = true;
      return;
    }
    report.value = { title: 'Save', applied: answer.result.applied, check: answer.result };
    if (answer.result.applied) {
      loadedText.value = text.value;
      loadedHash.value = answer.result.hash;
      await loadHistory();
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

const leaveText = 'The text in the editor is not saved. Leave the page?';
onBeforeRouteLeave(() => !dirty.value || window.confirm(leaveText));
const warnUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) e.preventDefault();
};
window.addEventListener('beforeunload', warnUnload);
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnUnload));
</script>

<template>
  <div class="page-head">
    <h1>Settings</h1>
  </div>
  <p v-if="me === null" class="sub">Loading…</p>
  <p v-else-if="!isAdmin(me)" class="empty">Only an admin can change the settings.</p>
  <template v-else>
    <p class="sub">
      The text of <code>factory.yaml</code>. A check changes nothing. A save applies the change with no restart, except
      the keys that need one.
    </p>
    <p v-if="error" class="error-box">{{ error }}</p>
    <div v-if="conflict" class="error-box">
      <p>The file changed after you loaded it.</p>
      <button :disabled="busy" @click="loadNewFile">Load the new file</button>
    </div>
    <YamlEditor v-model="text" />
    <div class="actions st-actions">
      <button :disabled="busy" @click="check">Check</button>
      <button :disabled="busy" @click="save">Save and apply</button>
      <button :disabled="busy" @click="reload">Reload from file</button>
      <span v-if="dirty" class="sub">Not saved</span>
    </div>
    <p v-if="notice" class="sub">{{ notice }}</p>

    <section v-if="report" class="card st-block">
      <h2>
        {{ report.title }}
        <span v-if="report.applied !== undefined" class="badge" :class="report.applied ? 'ok' : 'bad'">
          {{ report.applied ? 'applied' : 'not applied' }}
        </span>
      </h2>
      <p v-if="report.check.errors.length === 0" class="sub">No errors</p>
      <ul v-else class="bad">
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
    </section>

    <section v-if="confirm" class="card st-block">
      <h2>Confirm the save</h2>
      <ul v-if="confirm.errors.length" class="bad">
        <li v-for="l in errorLines(confirm.errors)" :key="l">{{ l }}</li>
      </ul>
      <p v-if="confirm.restart.length">Needs a restart: <code v-for="k in confirm.restart" :key="k">{{ k }} </code></p>
      <div class="st-diff">
        <pre
          v-for="(r, i) in rows"
          :key="i"
          :class="`st-${r.kind}`"
        >{{ r.kind === 'add' ? '+ ' : r.kind === 'remove' ? '- ' : '  ' }}{{ r.text }}</pre>
      </div>
      <div class="actions st-actions">
        <button :disabled="busy || confirm.errors.length > 0" @click="confirmSave">Confirm and save</button>
        <button :disabled="busy" @click="confirm = null">Cancel</button>
      </div>
    </section>

    <section class="card st-block">
      <h2>Saved copies</h2>
      <p v-if="history.length === 0" class="sub">No copies yet.</p>
      <ul v-else class="st-history">
        <li v-for="h in history" :key="h.name">
          <span :title="h.time">{{ ago(h.time) }}</span>
          <span class="sub">{{ h.size }} bytes</span>
          <button class="small-btn" :disabled="busy" @click="openHistory(h.name)">Open</button>
        </li>
      </ul>
      <template v-if="openCopy">
        <h3>{{ openCopy.name }}</h3>
        <YamlEditor :key="openCopy.name" :model-value="openCopy.text" read-only />
        <div class="actions st-actions">
          <button :disabled="busy" @click="copyToEditor">Load into editor</button>
          <button :disabled="busy" @click="openCopy = null">Close</button>
        </div>
      </template>
    </section>
  </template>
</template>

<style scoped>
.st-actions {
  margin: 10px 0;
  align-items: center;
}
.st-block {
  margin-top: 12px;
}
.st-history {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.st-history li {
  display: flex;
  gap: 12px;
  align-items: center;
}
.st-diff pre {
  margin: 0;
  padding: 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12.5px;
}
.st-add {
  background: var(--ok-soft);
  color: var(--ok);
}
.st-remove {
  background: var(--bad-soft);
  color: var(--bad);
}
.st-same {
  color: var(--muted);
}
</style>
