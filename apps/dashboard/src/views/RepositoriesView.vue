<script setup lang="ts">
import { ref } from 'vue';
import type { CheckStatus, RepositoryDto } from '@ai-factory/shared';
import { api, useChanges } from '../api';
import { ago } from '../format';

const repos = ref<RepositoryDto[]>([]);
const error = ref<string | null>(null);
const checking = ref(false);

async function load() {
  try {
    repos.value = await api.repositories();
    error.value = null;
  } catch (e) {
    error.value = (e as Error).message;
  }
}
useChanges(['repositories'], load);

async function recheck() {
  checking.value = true;
  try {
    await api.recheck();
    await load();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    checking.value = false;
  }
}

const ICON: Record<CheckStatus, string> = { ok: '✓', fail: '✗', note: 'i', unknown: '?' };
const TONE: Record<CheckStatus, string> = { ok: 'ok', fail: 'bad', note: 'info', unknown: '' };
</script>

<template>
  <div class="page-head">
    <h1>Repositories</h1>
    <button :disabled="checking" @click="recheck">{{ checking ? 'Checking…' : 'Check again' }}</button>
  </div>
  <p class="sub">The list comes from <code>factory.yaml</code>. Token values stay in environment variables.</p>
  <p v-if="error" class="error-box">{{ error }}</p>
  <section v-for="r in repos" :key="r.repo" class="card repo">
    <div class="head">
      <h2><a :href="`https://github.com/${r.repo}`" target="_blank" rel="noopener">{{ r.repo }}</a></h2>
      <span class="sub">
        label <code>{{ r.label }}</code> · token <code>{{ r.tokenEnv }}</code>
        <span class="badge" :class="r.tokenPresent ? 'ok' : 'bad'">{{ r.tokenPresent ? 'set' : 'not set' }}</span>
      </span>
    </div>
    <ul class="checks">
      <li v-for="c in r.checks" :key="c.id">
        <span class="icon badge" :class="TONE[c.status]">{{ ICON[c.status] }}</span>
        <div>
          <div>{{ c.title }}</div>
          <div class="sub small">{{ c.detail }}</div>
        </div>
      </li>
      <li v-if="r.checks.length === 0" class="sub">No check results yet.</li>
    </ul>
    <div class="sub small">
      Checked {{ ago(r.checkedAt) }} · polled {{ ago(r.lastPollAt) }}
      <span v-if="r.lastPollError" class="bad"> · poll error: {{ r.lastPollError }}</span>
    </div>
  </section>
</template>

<style scoped>
.repo {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 12px;
}
.head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.head h2 {
  margin: 0;
}
.checks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.checks li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.icon {
  width: 22px;
  height: 22px;
  justify-content: center;
  padding: 0;
  font-weight: 700;
}
.small {
  font-size: 12.5px;
}
.bad {
  color: var(--bad);
}
</style>
