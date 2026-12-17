<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ToolLockDto } from '@ai-factory/shared';
import { api } from '../api';
import { isAdmin } from '../auth';
import SettingsTabs from '../components/SettingsTabs.vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useMe } from '../composables/useMe';
import { ago } from '../format';
import { canRelock, currentRows, hasFloating, historyOf, shortChecksum } from '../tool-locks';

const me = useMe();
const { busy, error, run } = useAsyncAction();
const list = ref<ToolLockDto[]>([]);
const loaded = ref(false);
const open = ref<Set<number>>(new Set());

const admin = computed(() => isAdmin(me.value));
const rows = computed(() => currentRows(list.value));

const load = () =>
  run(async () => {
    list.value = await api.toolLocks();
    loaded.value = true;
  });
void load();

const relock = (row: ToolLockDto) => {
  if (!window.confirm(`Lock ${row.tool} ${row.request} again to the newest matching version?`)) return;
  return run(async () => {
    list.value = await api.relockTool(row.id);
  });
};
const relockAll = () => {
  if (!window.confirm('Lock all tools with a short version text again to the newest matching versions?')) return;
  return run(async () => {
    list.value = await api.relockFloating();
  });
};
function toggle(id: number) {
  const next = new Set(open.value);
  if (!next.delete(id)) next.add(id);
  open.value = next;
}
</script>

<template>
  <h1 class="mb-4 text-xl font-semibold">Settings</h1>
  <SettingsTabs />
  <p class="mb-3 text-muted">
    The locks of the tools. A lock fixes the exact version and the checksums of a tool for each version text in
    <code>factory.yaml</code>.
  </p>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-3" />
  <p v-if="!loaded && !error" class="text-muted">Loading…</p>
  <template v-else-if="loaded">
    <div v-if="admin" class="mb-3 flex items-center gap-2">
      <UButton
        color="neutral"
        variant="outline"
        :disabled="busy || !hasFloating(list)"
        :loading="busy"
        label="Re-lock all floating"
        @click="relockAll"
      />
    </div>
    <UEmpty v-if="rows.length === 0" icon="i-lucide-lock" title="No tool is locked yet." variant="outline" />
    <table v-else class="w-full text-left text-sm">
      <thead class="text-muted">
        <tr>
          <th class="py-1 pr-3">Tool</th>
          <th class="pr-3">Version text</th>
          <th class="pr-3">Version</th>
          <th class="pr-3">Checksums</th>
          <th class="pr-3">Locked by</th>
          <th class="pr-3">Locked at</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <template v-for="r in rows" :key="r.id">
          <tr class="border-t border-default align-top">
            <td class="py-1 pr-3 font-medium">{{ r.tool }}</td>
            <td class="pr-3"><code>{{ r.request }}</code></td>
            <td class="pr-3"><code>{{ r.version }}</code></td>
            <td class="pr-3">
              <div v-for="p in r.platforms" :key="p.platform">
                <span class="text-muted">{{ p.platform }}</span>
                <UTooltip :text="p.checksum ?? ''">
                  <code> {{ shortChecksum(p.checksum) }}</code>
                </UTooltip>
              </div>
            </td>
            <td class="pr-3">{{ r.lockedBy }}</td>
            <td class="pr-3">
              <UTooltip :text="r.lockedAt">
                <span>{{ ago(r.lockedAt) }}</span>
              </UTooltip>
            </td>
            <td class="whitespace-nowrap">
              <UButton v-if="canRelock(r, admin)" size="xs" :disabled="busy" label="Re-lock" @click="relock(r)" />
              <UButton
                v-if="historyOf(list, r).length"
                size="xs"
                color="neutral"
                variant="ghost"
                :label="open.has(r.id) ? 'Hide history' : 'History'"
                @click="toggle(r.id)"
              />
            </td>
          </tr>
          <template v-if="open.has(r.id)">
            <tr v-for="h in historyOf(list, r)" :key="h.id" class="text-muted">
              <td />
              <td />
              <td class="pr-3"><code>{{ h.version }}</code></td>
              <td class="pr-3">
                <div v-for="p in h.platforms" :key="p.platform">
                  <UTooltip :text="p.checksum ?? ''">
                    <code>{{ shortChecksum(p.checksum) }}</code>
                  </UTooltip>
                </div>
              </td>
              <td class="pr-3">{{ h.lockedBy }}</td>
              <td class="pr-3">{{ ago(h.lockedAt) }}</td>
              <td />
            </tr>
          </template>
        </template>
      </tbody>
    </table>
  </template>
</template>
