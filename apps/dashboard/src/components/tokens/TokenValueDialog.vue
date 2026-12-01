<script setup lang="ts">
import { useToast } from '@nuxt/ui/composables';

const props = defineProps<{ token: string }>();
const emit = defineEmits<{ close: [] }>();
const toast = useToast();

async function copy() {
  await navigator.clipboard.writeText(props.token);
  toast.add({ title: 'Copied', color: 'success' });
}
</script>

<template>
  <UModal :open="true" title="Your API token" @update:open="(open: boolean) => !open && emit('close')">
    <template #body>
      <UAlert
        color="warning"
        variant="subtle"
        title="Copy the token now. The factory does not show it again."
        class="mb-3"
      />
      <div class="flex items-center gap-2">
        <code class="min-w-0 flex-1 break-all rounded bg-elevated px-2 py-1.5">{{ token }}</code>
        <UButton icon="i-lucide-copy" color="neutral" variant="outline" aria-label="Copy the token" @click="copy" />
      </div>
    </template>
    <template #footer>
      <UButton label="Close" color="neutral" variant="subtle" @click="emit('close')" />
    </template>
  </UModal>
</template>
