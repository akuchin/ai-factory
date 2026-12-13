<script setup lang="ts">
import type { MeDto } from '@ai-factory/shared';
import type { DropdownMenuItem } from '@nuxt/ui';
import { useToast } from '@nuxt/ui/composables';
import { computed } from 'vue';
import { api } from '../api';
import { isAdmin, usesApiTokens } from '../auth';
import { THEMES, useTheme } from '../composables/useTheme';
import { errorText } from '../format';

const props = defineProps<{ me: MeDto | null; temporalUi: string | null }>();

const toast = useToast();
const { theme, setTheme } = useTheme();
const user = computed(() => (props.me?.mode === 'oidc' ? props.me.user : null));

async function logout() {
  try {
    await api.logout();
    location.assign('/login?loggedOut=1');
  } catch (e) {
    toast.add({ title: 'Sign out failed', description: errorText(e), color: 'error' });
  }
}

const items = computed<DropdownMenuItem[][]>(() => {
  const groups: DropdownMenuItem[][] = [];
  if (user.value) {
    groups.push([
      { type: 'label', label: user.value.name, description: user.value.email ?? undefined, icon: 'i-lucide-user' },
    ]);
  }
  const links: DropdownMenuItem[] = [{ label: 'Profile', icon: 'i-lucide-bell', to: '/profile' }];
  if (isAdmin(props.me)) links.push({ label: 'Settings', icon: 'i-lucide-settings', to: '/settings' });
  if (usesApiTokens(props.me)) links.push({ label: 'API tokens', icon: 'i-lucide-key-round', to: '/tokens' });
  if (props.temporalUi) {
    links.push({
      label: 'Temporal',
      icon: 'i-lucide-workflow',
      trailingIcon: 'i-lucide-external-link',
      to: props.temporalUi,
      target: '_blank',
    });
  }
  links.push({
    label: 'Theme',
    icon: 'i-lucide-palette',
    children: THEMES.map((t) => ({
      label: t.label,
      type: 'checkbox' as const,
      checked: theme.value === t.id,
      onSelect: () => setTheme(t.id),
    })),
  });
  groups.push(links);
  if (user.value) groups.push([{ label: 'Sign out', icon: 'i-lucide-log-out', onSelect: logout }]);
  return groups;
});
</script>

<template>
  <UDropdownMenu v-if="items.length" :items="items" :content="{ align: 'end' }" :ui="{ content: 'min-w-56' }">
    <UButton
      color="neutral"
      variant="ghost"
      icon="i-lucide-circle-user-round"
      trailing-icon="i-lucide-chevron-down"
      :aria-label="user ? `Menu of ${user.name}` : 'Menu'"
    />
  </UDropdownMenu>
</template>
