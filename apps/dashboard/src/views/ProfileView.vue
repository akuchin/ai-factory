<script setup lang="ts">
import type { ProfileDto } from '@ai-factory/shared';
import { useToast } from '@nuxt/ui/composables';
import { ref } from 'vue';
import { useAsyncAction } from '../composables/useAsyncAction';
import { getProfile, profileBody, profileForm, saveProfile, type ProfileForm } from '../profile';

const toast = useToast();
const { busy, error, load, run } = useAsyncAction();
const profile = ref<ProfileDto | null>(null);
const form = ref<ProfileForm>({ email: '', repos: [] });

function fill(next: ProfileDto) {
  profile.value = next;
  form.value = profileForm(next);
}

void load(async () => fill(await getProfile()));

const save = () =>
  run(async () => {
    fill(await saveProfile(profileBody(form.value)));
    toast.add({ title: 'Profile saved', color: 'success' });
  });
</script>

<template>
  <h1 class="mb-4 text-xl font-semibold text-highlighted">Profile</h1>
  <UAlert v-if="error" color="error" variant="subtle" :title="error" class="mb-4" />
  <template v-if="profile">
    <UAlert
      v-if="!profile.emailEnabled"
      color="warning"
      variant="subtle"
      title="Email notifications are off. An admin can turn them on with notifications.email in factory.yaml."
      class="mb-4"
    />
    <form class="flex max-w-xl flex-col gap-4" @submit.prevent="save">
      <UFormField label="Email address" help="The factory sends email only to a saved address.">
        <UInput v-model="form.email" type="email" placeholder="name@example.com" class="w-full" />
      </UFormField>
      <p v-if="form.repos.length === 0" class="text-muted">You cannot view any repository.</p>
      <div v-else class="flex flex-col gap-2">
        <USwitch
          v-for="row in form.repos"
          :key="row.repo"
          v-model="row.on"
          label="Send email notifications"
          :description="row.repo"
        />
      </div>
      <div>
        <UButton type="submit" label="Save" :loading="busy" />
      </div>
    </form>
  </template>
</template>
