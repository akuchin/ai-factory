<script setup lang="ts">
import { computed, h, ref, resolveComponent, watch } from 'vue';
import type { TableColumn } from '@nuxt/ui';
import type { AdminApiTokenDto, ApiTokenDto, NewApiTokenDto, RepositoryDto } from '@ai-factory/shared';
import { api } from '../api';
import { isAdmin } from '../auth';
import { useAsyncAction } from '../composables/useAsyncAction';
import { useMe } from '../composables/useMe';
import { ago } from '../format';
import DeleteDialog from '../components/tokens/DeleteDialog.vue';
import EditDialog from '../components/tokens/EditDialog.vue';
import NewTokenDialog from '../components/tokens/NewTokenDialog.vue';
import RegenerateDialog from '../components/tokens/RegenerateDialog.vue';
import TokenValueDialog from '../components/tokens/TokenValueDialog.vue';
import { useChoice } from '../composables/useChoice';

const me = useMe();
const { error, load } = useAsyncAction();
const tokens = ref<ApiTokenDto[]>([]);
const dayChoices = ref<number[]>([]);
const neverExpires = ref(false);
const maxPerUser = ref(0);
const repos = ref<RepositoryDto[]>([]);
const all = ref<AdminApiTokenDto[]>([]);
const tab = useChoice(['mine', 'all'], 'mine');
const userFilter = ref('');
const repoFilter = ref('');
const shownValue = ref<string | null>(null);

type Dialog =
  | { kind: 'new' }
  | { kind: 'edit'; token: ApiTokenDto }
  | { kind: 'regenerate'; token: ApiTokenDto }
  | { kind: 'delete'; token: ApiTokenDto };
const dialog = ref<Dialog | null>(null);

const refresh = () =>
  load(async () => {
    const [list, repositories] = await Promise.all([api.apiTokens(), api.repositories()]);
    tokens.value = list.tokens;
    dayChoices.value = list.dayChoices;
    neverExpires.value = list.neverExpires;
    maxPerUser.value = list.maxPerUser;
    repos.value = repositories;
  });
const refreshAll = () =>
  load(async () => {
    all.value = await api.adminApiTokens(userFilter.value, repoFilter.value);
  });
void refresh();

watch([userFilter, repoFilter, tab], () => {
  if (tab.value === 'all') void refreshAll();
});

const tabs = computed(() => [
  { label: 'My tokens', value: 'mine', slot: 'mine' as const },
  ...(isAdmin(me.value) ? [{ label: 'All tokens', value: 'all', slot: 'all' as const }] : []),
]);
const repoItems = computed(() => [
  { label: 'All repositories', value: '' },
  ...repos.value.map((r) => ({ label: r.repo, value: r.repo })),
]);
const pinnedClass = { class: { th: 'bg-default', td: 'bg-default' } };
const pinned = { left: [], right: ['actions'] };
const atLimit = computed(() => tokens.value.length >= maxPerUser.value);

function made(token: NewApiTokenDto) {
  dialog.value = null;
  shownValue.value = token.token;
  void refresh();
  if (tab.value === 'all') void refreshAll();
}

function done() {
  dialog.value = null;
  void refresh();
  if (tab.value === 'all') void refreshAll();
}

const UBadge = resolveComponent('UBadge');
const UButton = resolveComponent('UButton');
const expires = (t: ApiTokenDto) =>
  h('div', { class: 'flex items-center gap-2' }, [
    h('span', t.expiresAt === null ? 'Never' : new Date(t.expiresAt).toLocaleDateString()),
    t.expired ? h(UBadge, { color: 'error', variant: 'subtle', label: 'Expired' }) : null,
  ]);
const common: TableColumn<ApiTokenDto>[] = [
  { accessorKey: 'name', header: 'Name' },
  { id: 'token', header: 'Token', cell: ({ row }) => h('code', `${row.original.prefix}…`) },
  {
    id: 'repos',
    header: 'Repositories',
    cell: ({ row }) =>
      h(
        'div',
        { class: 'flex max-w-xs flex-wrap gap-1' },
        row.original.repos.map((r) => h(UBadge, { label: r, color: 'neutral', variant: 'subtle', size: 'sm' })),
      ),
  },
  { id: 'created', header: 'Created', cell: ({ row }) => new Date(row.original.createdAt).toLocaleDateString() },
  { id: 'expires', header: 'Expires', cell: ({ row }) => expires(row.original) },
  {
    id: 'used',
    header: 'Last used',
    cell: ({ row }) => (row.original.lastUsedAt ? ago(row.original.lastUsedAt) : 'Never'),
  },
];
const action = (label: string, icon: string, onClick: () => void) =>
  h(UButton, { label, icon, color: 'neutral', variant: 'ghost', size: 'xs', onClick });
const myColumns: TableColumn<ApiTokenDto>[] = [
  ...common,
  {
    id: 'actions',
    header: '',
    meta: pinnedClass,
    cell: ({ row }) =>
      h('div', { class: 'flex justify-end gap-1' }, [
        action('Edit', 'i-lucide-pencil', () => (dialog.value = { kind: 'edit', token: row.original })),
        action('Regenerate', 'i-lucide-refresh-cw', () => (dialog.value = { kind: 'regenerate', token: row.original })),
        action('Delete', 'i-lucide-trash-2', () => (dialog.value = { kind: 'delete', token: row.original })),
      ]),
  },
];
const allColumns: TableColumn<AdminApiTokenDto>[] = [
  { id: 'owner', header: 'Owner', cell: ({ row }) => row.original.owner.name },
  ...(common as TableColumn<AdminApiTokenDto>[]),
  {
    id: 'actions',
    header: '',
    meta: pinnedClass,
    cell: ({ row }) =>
      h('div', { class: 'flex justify-end' }, [
        action('Delete', 'i-lucide-trash-2', () => (dialog.value = { kind: 'delete', token: row.original })),
      ]),
  },
];
</script>

<template>
  <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
    <h1 class="text-xl font-semibold">API tokens</h1>
    <span class="text-muted"
      >A tool that is not a browser uses a token to read the API. A token cannot change anything.</span
    >
  </div>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <UTabs v-model="tab" :items="tabs" :content="true">
    <template #mine>
      <div class="mb-3 flex items-center justify-between gap-3">
        <span class="text-muted">{{ tokens.length }} of {{ maxPerUser }} tokens</span>
        <UButton label="New token" icon="i-lucide-plus" :disabled="atLimit" @click="dialog = { kind: 'new' }" />
      </div>
      <UTable :data="tokens" :columns="myColumns" :column-pinning="pinned" />
      <UEmpty v-if="tokens.length === 0" icon="i-lucide-key-round" title="You have no API tokens." variant="outline" />
    </template>
    <template #all>
      <div class="mb-3 flex flex-wrap gap-3">
        <UInput v-model="userFilter" icon="i-lucide-search" placeholder="Search by user" />
        <USelect v-model="repoFilter" :items="repoItems" class="min-w-56" />
      </div>
      <UTable :data="all" :columns="allColumns" :column-pinning="pinned" />
    </template>
  </UTabs>
  <NewTokenDialog
    v-if="dialog?.kind === 'new'"
    :day-choices="dayChoices"
    :never-expires="neverExpires"
    :repos="repos"
    @close="dialog = null"
    @made="made"
  />
  <EditDialog
    v-if="dialog?.kind === 'edit'"
    :id="dialog.token.id"
    :name="dialog.token.name"
    :repos="dialog.token.repos"
    :options="repos"
    @close="dialog = null"
    @saved="done"
  />
  <RegenerateDialog
    v-if="dialog?.kind === 'regenerate'"
    :id="dialog.token.id"
    :name="dialog.token.name"
    :day-choices="dayChoices"
    :never-expires="neverExpires"
    :repos="dialog.token.repos"
    :options="repos"
    @close="dialog = null"
    @made="made"
  />
  <DeleteDialog
    v-if="dialog?.kind === 'delete'"
    :id="dialog.token.id"
    :name="dialog.token.name"
    @close="dialog = null"
    @deleted="done"
  />
  <TokenValueDialog v-if="shownValue" :token="shownValue" @close="shownValue = null" />
</template>
