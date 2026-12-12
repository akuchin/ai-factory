<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { NavigationMenuItem } from '@nuxt/ui';
import { uiConfig } from './api';
import UserMenu from './components/UserMenu.vue';
import { docsLink } from './docs-link';
import { currentMe as me, useMe } from './composables/useMe';

const route = useRoute();
const temporalUi = ref<string | null>(null);
const docsUrl = ref<string | null>(null);
const docs = computed(() => docsLink(!!route.meta.public, docsUrl.value));

const nav: NavigationMenuItem[] = [
  { label: 'Board', icon: 'i-lucide-layout-dashboard', to: '/', exact: true },
  { label: 'Runners', icon: 'i-lucide-server', to: '/runners' },
  { label: 'Repositories', icon: 'i-lucide-git-branch', to: '/repositories' },
  { label: 'Reports', icon: 'i-lucide-chart-column', to: '/reports' },
];

// why: main.ts mounts the app after the first navigation, so meta is set here. The login page must not call the API.
watch(
  () => route.meta.public,
  async (isPublic) => {
    if (isPublic) return;
    useMe();
    const cfg = await uiConfig();
    temporalUi.value = cfg.temporalUiUrl;
    docsUrl.value = cfg.docsUrl;
  },
  { immediate: true },
);
</script>

<template>
  <UApp>
    <header
      class="sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-default bg-default px-4 py-2 sm:px-5"
    >
      <RouterLink to="/" class="flex items-center gap-2.5 font-semibold text-highlighted">
        <img class="size-7.5" src="/favicon.svg" alt="">
        AI Factory
      </RouterLink>
      <UNavigationMenu v-if="!route.meta.public" :items="nav" class="min-w-0" />
      <div class="ml-auto flex items-center gap-1">
        <UTooltip v-if="docs" text="Documentation">
          <UButton
            icon="i-lucide-book-open"
            aria-label="Documentation"
            color="neutral"
            variant="ghost"
            :href="docs"
            target="_blank"
            rel="noopener"
          />
        </UTooltip>
        <UserMenu v-if="!route.meta.public" :me="me" :temporal-ui="temporalUi" />
        <UColorModeButton />
      </div>
    </header>
    <main class="mx-auto max-w-[1600px] px-4 py-3 sm:p-5">
      <RouterView />
    </main>
  </UApp>
</template>
