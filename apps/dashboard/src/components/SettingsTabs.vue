<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

const route = useRoute();
const router = useRouter();
const items = [
  { label: 'Config', value: '/settings' },
  { label: 'Tools', value: '/settings/tools' },
];
const current = computed(() => (route.path.startsWith('/settings/tools') ? '/settings/tools' : '/settings'));
</script>

<template>
  <UTabs
    :model-value="current"
    :items="items"
    :content="false"
    size="sm"
    class="mb-4"
    aria-label="Settings"
    @update:model-value="router.push(String($event))"
  />
</template>
