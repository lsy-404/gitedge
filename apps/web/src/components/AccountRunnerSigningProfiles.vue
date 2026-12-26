<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { SigningProfileMetadata } from "../../../../packages/contracts/src/signing";
import { errorMessage } from "../lib/api";
import { approveSigningProfile, listSigningProfiles } from "../lib/runnerSigning";
import { useReauthRetry } from "../lib/reauth";
import { FluentButton } from "@platform-kit/fluent/vue";
import AppIcon from "./AppIcon.vue";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import SigningTesters from "./SigningTesters.vue";

const props = defineProps<{ repositoryId: string }>();
const emit = defineEmits<{ loaded: [profiles: SigningProfileMetadata[]] }>();
const { t } = useI18n();
const reauth = useReauthRetry();
const managing = ref("");
const testersLocked = ref(false);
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
    <h3>{{ t("runnerSigningProfilesTitle") }}</h3>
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
    <ul v-if="profiles.length" class="settings-list profile-list">
      <li
        v-for="profile in profiles"
        :key="profile.name"
        class="signing-profile"
        :class="{ expanded: managing === profile.name }"
      >
        <div class="profile-title">
          <strong>{{ profile.name }}</strong>
          <span class="row-meta">{{ t(`runnerSigningPlatform_${profile.platform}`) }}</span>
          <RouterLink
            :to="{
              path: '/settings/account',
              query: { section: 'code-signing', profile: profile.name },
            }"
            :aria-label="t('codeSigningHistoryFor', { profile: profile.name })"
            ><AppIcon name="clock" :size="14" />{{ t("codeSigningHistory") }}</RouterLink
          >
        </div>
        <FluentButton
          v-if="profile.testFlight"
          type="button"
          size="small"
          :disabled="testersLocked"
          :aria-expanded="managing === profile.name"
          @click="managing = managing === profile.name ? '' : profile.name"
          >{{ t("testFlightManageTesters") }}</FluentButton
        >
        <SigningTesters
          v-if="managing === profile.name"
          :repository-id="repositoryId"
          :profile="profile.name"
          @locked="testersLocked = $event"
        />
        <div class="row-meta">
          {{ profile.workflowPath }} · {{ profile.workflowOid.slice(0, 12) }}
        </div>
      </li>
    </ul>
    <p v-if="!loading && !profiles.length" class="row-meta">
      {{ t("runnerSigningProfilesEmpty") }}
    </p>
  </section>
</template>

<style scoped>
.signing-profiles {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
}
.signing-profiles h3,
.signing-profiles p {
  margin: 0;
}
.profile-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 21rem), 1fr));
  gap: var(--space-3) var(--space-5);
}
.signing-profile.expanded {
  grid-column: 1 / -1;
}
.profile-title,
.profile-title a {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
.profile-title a {
  margin-inline-start: auto;
  gap: var(--space-1);
  font-size: var(--font-size-meta);
}
.profile-title .row-meta {
  margin: 0;
}
.profile-approval {
  display: grid;
  gap: var(--space-2);
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
  max-width: 38rem;
}
.profile-approval label {
  grid-column: 1 / -1;
}
.profile-approval input {
  min-width: 0;
  width: 100%;
}
.signing-profile {
  border-top: 1px solid var(--border-muted);
  padding-top: var(--space-3);
  overflow-wrap: anywhere;
}
@media (max-width: 700px) {
  .profile-approval {
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
  }
}
</style>
