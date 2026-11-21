<script setup lang="ts">
import type { MeDto } from '@ai-factory/shared';
import { ChevronDown, CircleUserRound, ExternalLink, LogOut, Settings, User, Workflow } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { isAdmin } from '../auth';
import { errorText } from '../format';

const props = defineProps<{ me: MeDto | null; temporalUi: string | null }>();

const route = useRoute();
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const logoutError = ref<string | null>(null);

const user = computed(() => (props.me?.mode === 'oidc' ? props.me.user : null));
const empty = computed(() => !user.value && !isAdmin(props.me) && !props.temporalUi);

function onOutside(e: Event) {
  if (!root.value?.contains(e.target as Node)) open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') open.value = false;
}
watch(open, (now) => {
  if (now) {
    window.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey);
  } else {
    window.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('keydown', onKey);
  }
});
watch(
  () => route.fullPath,
  () => {
    open.value = false;
  },
);
onBeforeUnmount(() => {
  open.value = false;
});

async function logout() {
  try {
    await api.logout();
    location.assign('/login?loggedOut=1');
  } catch (e) {
    logoutError.value = errorText(e);
  }
}
</script>

<template>
  <div v-if="!empty" ref="root" class="user-menu">
    <button
      class="trigger"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-label="user ? `Menu of ${user.name}` : 'Menu'"
      @click="open = !open"
    >
      <CircleUserRound :size="22" />
      <ChevronDown :size="16" />
    </button>
    <div v-if="open" class="menu" role="menu">
      <template v-if="user">
        <div class="who" :title="user.email ?? undefined">
          <User :size="16" />
          <span>
            {{ user.name }}
            <small v-if="user.email">{{ user.email }}</small>
          </span>
        </div>
        <hr>
      </template>
      <RouterLink v-if="isAdmin(me)" to="/settings" role="menuitem">
        <Settings :size="16" />
        Settings
      </RouterLink>
      <a v-if="temporalUi" :href="temporalUi" target="_blank" rel="noopener" role="menuitem">
        <Workflow :size="16" />
        Temporal
        <ExternalLink :size="12" class="ext" />
      </a>
      <template v-if="user">
        <hr v-if="isAdmin(me) || temporalUi">
        <button type="button" role="menuitem" @click="logout">
          <LogOut :size="16" />
          Sign out
        </button>
        <div v-if="logoutError" class="error">{{ logoutError }}</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.user-menu {
  position: relative;
}
.trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  color: var(--text);
}
.trigger:hover,
.trigger[aria-expanded="true"] {
  background: var(--surface-2);
}
.menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 220px;
  padding: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: 0 6px 20px rgb(0 0 0 / 0.12);
}
.menu a,
.menu button,
.who {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  font: inherit;
  font-size: 13.5px;
  color: var(--text);
  text-align: left;
  white-space: nowrap;
}
.menu a,
.menu button {
  border: 0;
  background: transparent;
  text-decoration: none;
}
.menu a:hover,
.menu button:hover,
.menu a:focus-visible,
.menu button:focus-visible {
  background: var(--surface-2);
}
.menu svg {
  color: var(--muted);
}
.menu .ext {
  margin-left: auto;
}
.who small {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
hr {
  margin: 4px 0;
  border: 0;
  border-top: 1px solid var(--border);
}
.error {
  padding: 4px 10px;
  color: var(--bad);
  font-size: 12px;
  white-space: normal;
}
</style>
