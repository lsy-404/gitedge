<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { FluentButton } from "@platform-kit/fluent/vue";
import type { SigningProfileMetadata } from "../../../../packages/contracts/src/signing";
import type { Repository } from "../lib/api";
import { api, errorMessage } from "../lib/api";
import AppIcon from "./AppIcon.vue";
import StatusState from "./StatusState.vue";
import AccountRunnerAccess from "./AccountRunnerAccess.vue";
import AccountRunnerSigningProfiles from "./AccountRunnerSigningProfiles.vue";
import SigningCredentials from "./SigningCredentials.vue";
import SigningAppleTeam from "./SigningAppleTeam.vue";
import SigningIpaUpload from "./SigningIpaUpload.vue";
import SigningApkUpload from "./SigningApkUpload.vue";
import SigningExtension from "./SigningExtension.vue";
import SigningApplications from "./SigningApplications.vue";
import SigningTrustedSources from "./SigningTrustedSources.vue";

const { t } = useI18n();
const router = useRouter();
const route = useRoute();
defineProps<{ manage: boolean; upload: boolean }>();
const emit = defineEmits<{ history: [] }>();
const groups = [
  { key: "profiles", label: "runnerProfileGroup" },
  { key: "apple", label: "signingAppleTitle" },
  { key: "credentials", label: "runnerAccessGroup" },
  { key: "repository", label: "runnerServiceRepository" },
] as const;
const group = computed(
  () => groups.find((item) => item.key === route.query.group)?.key ?? "profiles"
);
const signingTypes = [
  { key: "ipa", label: "signingFileType_ipa" },
  { key: "apk", label: "signingFileType_apk" },
  { key: "extension", label: "signingFileType_extension" },
] as const;
const signingType = ref<(typeof signingTypes)[number]["key"]>("ipa");
const repository = ref<Repository | null>(null);
const profileList = useTemplateRef("profileList");
const profiles = ref<SigningProfileMetadata[]>([]);
const loading = ref(true);
const creating = ref(false);
const error = ref("");
let controller: AbortController | null = null;
let disposed = false;

function repositoryPath(section: "code" | "actions" | "settings"): string {
  const current = repository.value;
  return current
    ? `/${encodeURIComponent(current.owner)}/${encodeURIComponent(current.slug)}/${section}`
    : "/";
}

function workflowDirectoryPath(): string {
  const current = repository.value;
  return current
    ? `/${encodeURIComponent(current.owner)}/${encodeURIComponent(current.slug)}/tree/.github/workflows`
    : "/";
}

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  error.value = "";
  try {
    const result = await api.accountRunner(current.signal);
    if (!current.signal.aborted) repository.value = result.repository;
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorMessage(cause, t);
  } finally {
    if (controller === current) controller = null;
    if (!disposed && !current.signal.aborted) loading.value = false;
  }
}

async function create(): Promise<void> {
  creating.value = true;
  error.value = "";
  try {
    repository.value = await api.createAccountRunner();
    await router.push(repositoryPath("actions"));
  } catch (cause) {
    error.value = errorMessage(cause, t);
  } finally {
    creating.value = false;
  }
}

onMounted(() => void load());
onUnmounted(() => {
  disposed = true;
  controller?.abort();
});
</script>

<template>
  <div class="account-runner-cards">
    <section v-show="upload" class="box signing-workbench" :aria-label="t('signingUploadTitle')">
      <fieldset class="signing-types">
        <legend>{{ t("signingFileType") }}</legend>
        <label v-for="type in signingTypes" :key="type.key">
          <input v-model="signingType" type="radio" name="signing-file-type" :value="type.key" />
          {{ t(type.label) }}
        </label>
      </fieldset>
      <SigningExtension
        v-show="signingType === 'extension'"
        :active="upload && signingType === 'extension'"
      />
      <template v-if="repository">
        <SigningIpaUpload v-show="signingType === 'ipa'" :repository-id="repository.id" />
        <SigningApkUpload
          v-show="signingType === 'apk'"
          :repository-id="repository.id"
          :active="upload && signingType === 'apk'"
          @history="emit('history')"
        />
      </template>
      <div v-else v-show="signingType !== 'extension'">
        <StatusState v-if="loading" :loading="true" />
        <StatusState v-else-if="error" :error="error" @retry="load" />
        <template v-else>
          <p>{{ t("accountRunnerEmpty") }}</p>
          <FluentButton type="button" :busy="creating" :disabled="creating" @click="create">
            {{ t("accountRunnerCreate") }}
          </FluentButton>
        </template>
      </div>
    </section>
    <section
      v-if="manage && !repository && !upload"
      class="box account-runner-services"
      :aria-label="t('accountRunnerTitle')"
    >
      <StatusState v-if="loading" :loading="true" />
      <StatusState v-else-if="error" :error="error" @retry="load" />
      <template v-else>
        <h3>{{ t("accountRunnerTitle") }}</h3>
        <p>{{ t("accountRunnerEmpty") }}</p>
        <FluentButton type="button" :busy="creating" :disabled="creating" @click="create">
          {{ t("accountRunnerCreate") }}
        </FluentButton>
      </template>
    </section>
    <template v-if="repository && manage">
      <div
        class="settings-actions service-groups"
        role="group"
        :aria-label="t('runnerTab_services')"
      >
        <FluentButton
          v-for="item in groups"
          :key="item.key"
          type="button"
          size="small"
          toggle
          :pressed="group === item.key"
          @click="router.replace({ query: { ...route.query, group: item.key } })"
        >
          {{ t(item.label) }}
        </FluentButton>
      </div>
      <div v-show="group === 'profiles'" class="account-runner-cards">
        <SigningApplications :repository-id="repository.id" @decided="profileList?.refresh()" />
        <AccountRunnerSigningProfiles
          ref="profileList"
          :repository-id="repository.id"
          @loaded="profiles = $event"
        />
      </div>
      <SigningAppleTeam
        v-if="group === 'apple'"
        :repository-id="repository.id"
        :profiles="profiles"
      />
      <template v-if="group === 'credentials'">
        <SigningCredentials :repository-id="repository.id" />
        <SigningTrustedSources :repository-id="repository.id" />
        <AccountRunnerAccess :repository-id="repository.id" />
      </template>
      <section
        v-show="group === 'repository'"
        class="box account-runner-services"
        :aria-label="t('runnerServiceRepository')"
      >
        <h3><AppIcon name="lock" /> {{ repository.owner }}/{{ repository.name }}</h3>
        <p>{{ t("accountRunnerDescription") }}</p>
        <p class="row-meta">{{ t("accountRunnerPrivateLock") }}</p>
        <nav class="settings-actions" :aria-label="t('accountRunnerLinks')">
          <RouterLink class="btn btn-sm" :to="repositoryPath('code')">{{
            t("accountRunnerOpenCode")
          }}</RouterLink>
          <RouterLink class="btn btn-sm" :to="repositoryPath('actions')">{{
            t("accountRunnerOpenActions")
          }}</RouterLink>
          <RouterLink class="btn btn-sm" :to="workflowDirectoryPath()">{{
            t("accountRunnerEditWorkflows")
          }}</RouterLink>
          <RouterLink class="btn btn-sm" :to="repositoryPath('settings')">{{
            t("accountRunnerSettings")
          }}</RouterLink>
        </nav>
        <p class="row-meta">{{ t("accountRunnerServiceScope") }}</p>
      </section>
    </template>
  </div>
</template>

<style scoped>
.account-runner-cards,
.account-runner-services {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  min-width: 0;
}
.signing-workbench {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
  padding: var(--space-4);
}
.signing-types {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.signing-types legend {
  margin-bottom: var(--space-2);
}
.signing-types label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
.account-runner-services {
  gap: var(--space-3);
  justify-items: start;
  padding: var(--space-4);
  overflow-wrap: anywhere;
}
.account-runner-services h3,
.account-runner-services p {
  margin: 0;
}
.account-runner-services h3 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.account-runner-services .btn {
  height: auto;
  white-space: normal;
}
@media (max-width: 600px), (min-width: 761px) and (max-width: 920px) {
  .service-groups {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .service-groups button {
    white-space: normal;
  }
}
</style>
