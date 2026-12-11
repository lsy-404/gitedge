<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { SigningProfileMetadata } from "../../../../packages/contracts/src/signing";
import { errorMessage } from "../lib/api";
import { approveSigningProfile, listSigningProfiles } from "../lib/runnerSigning";
import { useReauthRetry } from "../lib/reauth";
import { FluentButton } from "@platform-kit/fluent/vue";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";

const props = defineProps<{ repositoryId: string }>();
const emit = defineEmits<{ loaded: [profiles: SigningProfileMetadata[]] }>();
const { t } = useI18n();
const reauth = useReauthRetry();
const profileName = ref("");
const profiles = ref<SigningProfileMetadata[]>([]);
const loading = ref(false);
const busy = ref<string | null>(null);
const error = ref("");

async function refresh(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    profiles.value = await listSigningProfiles(props.repositoryId);
    emit("loaded", profiles.value);
  } catch (cause) {
    if (reauth.intercept(cause, refresh)) return;
    error.value = errorMessage(cause, t);
  } finally {
    loading.value = false;
  }
}

async function approve(): Promise<void> {
  if (busy.value || !/^[a-z][a-z0-9-]{0,63}$/.test(profileName.value)) return;
  const name = profileName.value;
  busy.value = "approve";
  error.value = "";
  try {
    await approveSigningProfile(props.repositoryId, name);
    profileName.value = "";
    await refresh();
  } catch (cause) {
    if (reauth.intercept(cause, approve)) return;
    error.value = errorMessage(cause, t);
  } finally {
    busy.value = null;
  }
}

defineExpose({ refresh });
onMounted(() => void refresh());
</script>

<template>
  <section class="box signing-profiles" :aria-label="t('runnerSigningProfilesTitle')">
    <h4>{{ t("runnerSigningProfilesTitle") }}</h4>
    <p class="row-meta">{{ t("runnerSigningProfilesDescription") }}</p>
    <NoticeBar v-if="error" intent="error">{{ error }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <form class="profile-approval" @submit.prevent="approve">
      <label class="field-label" for="runner-signing-profile-name">{{
        t("runnerSigningProfileName")
      }}</label>
      <input
        id="runner-signing-profile-name"
        v-model.trim="profileName"
        autocomplete="off"
        maxlength="64"
        pattern="[a-z][a-z0-9-]{0,63}"
        :placeholder="t('runnerSigningProfileNameExample')"
      />
      <FluentButton
        type="submit"
        :busy="busy === 'approve'"
        :disabled="busy !== null || !profileName"
      >
        {{ t("runnerSigningProfileApprove") }}
      </FluentButton>
    </form>
    <p class="row-meta">{{ t("runnerSigningProfilePathHint") }}</p>
    <p v-if="loading && !profiles.length" class="row-meta">{{ t("loading") }}</p>
    <article v-for="profile in profiles" :key="profile.name" class="signing-profile">
      <div>
        <strong>{{ profile.name }}</strong>
        <span class="row-meta"> · {{ t(`runnerSigningPlatform_${profile.platform}`) }}</span>
      </div>
      <div class="row-meta">
        {{ profile.workflowPath }} · {{ profile.workflowOid.slice(0, 12) }}
      </div>
    </article>
    <p v-if="!loading && !profiles.length" class="row-meta">
      {{ t("runnerSigningProfilesEmpty") }}
    </p>
  </section>
</template>

<style scoped>
.signing-profiles {
  display: grid;
  gap: 0.65rem;
  padding: var(--space-4);
}
.signing-profiles h4,
.signing-profiles p {
  margin: 0;
}
.profile-approval,
.signing-profile {
  display: grid;
  gap: 0.5rem;
}
.profile-approval {
  grid-template-columns: minmax(12rem, 1fr) auto;
  align-items: end;
  max-width: 38rem;
}
.profile-approval label {
  grid-column: 1 / -1;
}
.profile-approval input {
  min-height: 2.5rem;
  padding: 0.4rem 0.6rem;
}
.signing-profile {
  border-top: 1px solid var(--color-border, #d1d5db);
  padding-top: 0.65rem;
}
</style>
