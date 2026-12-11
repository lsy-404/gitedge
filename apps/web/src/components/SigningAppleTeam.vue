<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import { SigningAppleTeamSettingsSchema } from "../../../../packages/contracts/src/signing";
import type {
  SigningAppleCredentialKind,
  SigningAppleTeamStatus,
  SigningApplicationPlatform,
  SigningProfileMetadata,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import { readCredentialFile, readFileBase64 } from "../lib/runnerSigning";
import { useSigningAction } from "../lib/signingAction";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import TextField from "./TextField.vue";

interface WorkflowForm {
  path: string;
  oid: string;
  timeout: string;
}

const PLATFORMS: SigningApplicationPlatform[] = ["ios", "macos"];
const KIND_KEYS: Record<SigningAppleCredentialKind, string> = {
  "apple-development": "signingAppleKind_development",
  "apple-developer-id": "signingAppleKind_developerId",
  "apple-connect": "signingAppleKind_connect",
};
const KIND_SOURCE_PLATFORM: Record<SigningAppleCredentialKind, SigningApplicationPlatform> = {
  "apple-development": "ios",
  "apple-developer-id": "macos",
  "apple-connect": "macos",
};
const PROFILE_SOURCE_KEYS: Record<SigningAppleTeamStatus["profiles"][number]["source"], string> = {
  connect: "signingAppleProfileSource_connect",
  upload: "signingAppleProfileSource_upload",
};
const DEFAULT_TIMEOUT = "60";

const props = defineProps<{ repositoryId: string; profiles: SigningProfileMetadata[] }>();
const { t, d } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const status = ref<SigningAppleTeamStatus | null>(null);
const loadError = ref("");
const formError = ref("");
const teamId = ref("");
const bundlePrefix = ref("");
const workflows = reactive<Record<SigningApplicationPlatform, WorkflowForm>>({
  ios: { path: "", oid: "", timeout: DEFAULT_TIMEOUT },
  macos: { path: "", oid: "", timeout: DEFAULT_TIMEOUT },
});
const bundleId = ref("");
let controller: AbortController | null = null;

/** Fills empty workflow fields from stored settings, then from an approved profile of the same platform. */
function seed(): void {
  const settings = status.value?.settings;
  if (settings && !teamId.value) teamId.value = settings.teamId;
  if (settings?.bundlePrefix && !bundlePrefix.value) bundlePrefix.value = settings.bundlePrefix;
  for (const platform of PLATFORMS) {
    const form = workflows[platform];
    if (form.path || form.oid) continue;
    const stored = settings?.[platform];
    const profile = props.profiles.find((item) => item.platform === platform);
    if (stored) {
      form.path = stored.workflowPath;
      form.oid = stored.workflowOid;
      form.timeout = String(stored.timeoutMinutes);
    } else if (profile) {
      form.path = profile.workflowPath;
      form.oid = profile.workflowOid;
    }
  }
}

function applyStatus(next: SigningAppleTeamStatus): void {
  status.value = next;
  seed();
}

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loadError.value = "";
  try {
    const result = await api.signingAppleTeam(props.repositoryId, current.signal);
    if (!current.signal.aborted) applyStatus(result);
  } catch (cause) {
    if (!current.signal.aborted) loadError.value = errorMessage(cause, t);
  }
}

function workflowSettings(form: WorkflowForm) {
  if (!form.path && !form.oid) return undefined;
  return {
    workflowPath: form.path,
    workflowOid: form.oid,
    timeoutMinutes: Number(form.timeout),
  };
}

function save(): Promise<void> {
  const parsed = SigningAppleTeamSettingsSchema.safeParse({
    teamId: teamId.value,
    bundlePrefix: bundlePrefix.value.trim() || undefined,
    ios: workflowSettings(workflows.ios),
    macos: workflowSettings(workflows.macos),
  });
  if (!parsed.success) {
    formError.value = t("signingAppleSettingsInvalid");
    return Promise.resolve();
  }
  formError.value = "";
  return run("settings", async () => {
    applyStatus(await api.saveSigningAppleTeam(props.repositoryId, parsed.data));
  });
}

async function installCredentials(kind: SigningAppleCredentialKind, event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  let credentials: Record<string, unknown>;
  try {
    credentials = await readCredentialFile(file);
  } catch {
    formError.value = t("runnerSigningCredentialsFileInvalid");
    return;
  }
  formError.value = "";
  await run(kind, async () => {
    applyStatus(await api.installSigningAppleCredentials(props.repositoryId, kind, credentials));
  });
}

function sourceProfiles(kind: SigningAppleCredentialKind): SigningProfileMetadata[] {
  return props.profiles.filter((profile) => profile.platform === KIND_SOURCE_PLATFORM[kind]);
}

async function importCredentials(kind: SigningAppleCredentialKind, event: Event): Promise<void> {
  const select = event.currentTarget;
  if (!(select instanceof HTMLSelectElement)) return;
  const profile = select.value;
  select.value = "";
  if (!profile) return;
  formError.value = "";
  await run(kind, async () => {
    applyStatus(await api.importSigningAppleCredentials(props.repositoryId, kind, profile));
  });
}

function removeCredentials(kind: SigningAppleCredentialKind): Promise<void> {
  if (busy.value || !window.confirm(t("runnerSigningCredentialsRemoveConfirm")))
    return Promise.resolve();
  return run(kind, async () => {
    applyStatus(await api.removeSigningAppleCredentials(props.repositoryId, kind));
  });
}

async function installProfile(event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  input.value = "";
  const id = bundleId.value.trim();
  if (!file || !id) return;
  let profile: string;
  try {
    profile = await readFileBase64(file);
  } catch {
    formError.value = t("signingAppleProfileFileInvalid");
    return;
  }
  formError.value = "";
  await run("profile", async () => {
    applyStatus(await api.installSigningAppleProfile(props.repositoryId, id, profile));
    bundleId.value = "";
  });
}

function removeProfile(id: string): Promise<void> {
  if (busy.value || !window.confirm(t("signingAppleProfileRemoveConfirm", { id })))
    return Promise.resolve();
  return run(`profile:${id}`, async () => {
    applyStatus(await api.removeSigningAppleProfile(props.repositoryId, id));
  });
}

watch(() => props.profiles, seed);
onMounted(() => void load());
onUnmounted(() => controller?.abort());
</script>

<template>
  <section
    class="box team-card"
    :aria-label="t('signingAppleTitle')"
    :aria-busy="!status && !loadError"
  >
    <h3>{{ t("signingAppleTitle") }}</h3>
    <NoticeBar v-if="loadError" intent="error">{{ loadError }}</NoticeBar>
    <NoticeBar v-if="actionError || formError" intent="error">{{
      actionError || formError
    }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <template v-if="status">
      <form class="team-form" @submit.prevent="save">
        <TextField
          v-model="teamId"
          class="team-id"
          autocomplete="off"
          spellcheck="false"
          maxlength="10"
          pattern="[A-Z0-9]{10}"
          required
          :disabled="busy !== null"
          >{{ t("signingAppleTeamId") }}</TextField
        >
        <TextField
          v-model="bundlePrefix"
          class="team-prefix"
          autocomplete="off"
          spellcheck="false"
          maxlength="100"
          :placeholder="t('signingAppleBundlePrefixHint')"
          :disabled="busy !== null"
          >{{ t("signingAppleBundlePrefix") }}</TextField
        >
        <fieldset v-for="platform in PLATFORMS" :key="platform" class="team-workflow">
          <legend>{{ t(`runnerSigningPlatform_${platform}`) }}</legend>
          <TextField
            v-model="workflows[platform].path"
            autocomplete="off"
            spellcheck="false"
            :placeholder="t('signingAppleWorkflowPlaceholder')"
            :disabled="busy !== null"
            >{{ t("signingAppleWorkflowPath") }}</TextField
          >
          <TextField
            v-model="workflows[platform].oid"
            autocomplete="off"
            spellcheck="false"
            maxlength="40"
            pattern="[0-9a-f]{40}"
            :disabled="busy !== null"
            >{{ t("signingAppleWorkflowOid") }}</TextField
          >
          <TextField
            v-model="workflows[platform].timeout"
            type="number"
            min="1"
            max="360"
            :disabled="busy !== null"
            >{{ t("signingAppleTimeout") }}</TextField
          >
        </fieldset>
        <FluentButton
          type="submit"
          tone="primary"
          :busy="busy === 'settings'"
          :disabled="busy !== null"
          >{{ t("save") }}</FluentButton
        >
      </form>

      <ul class="team-list" :aria-label="t('signingAppleCredentials')">
        <li v-for="item in status.credentials" :key="item.kind">
          <div>
            <strong>{{ t(KIND_KEYS[item.kind]) }}</strong>
            <span class="row-meta">
              {{
                item.configured
                  ? t("runnerSigningCredentialConfigured")
                  : t("runnerSigningCredentialMissing")
              }}<template v-if="item.updatedAt"> · {{ d(item.updatedAt, "long") }}</template>
            </span>
          </div>
          <div class="team-actions">
            <label class="btn btn-sm file-button" :aria-disabled="busy !== null">
              {{ t("signingAppleUpload") }}
              <input
                class="visually-hidden"
                type="file"
                accept="application/json,.json"
                :aria-label="`${t('signingAppleUpload')} ${t(KIND_KEYS[item.kind])}`"
                :disabled="busy !== null"
                @change="installCredentials(item.kind, $event)"
              />
            </label>
            <select
              v-if="sourceProfiles(item.kind).length"
              class="team-import"
              :aria-label="`${t('signingAppleImport')} ${t(KIND_KEYS[item.kind])}`"
              :disabled="busy !== null"
              @change="importCredentials(item.kind, $event)"
            >
              <option value="">{{ t("signingAppleImport") }}</option>
              <option
                v-for="profile in sourceProfiles(item.kind)"
                :key="profile.name"
                :value="profile.name"
              >
                {{ profile.name }}
              </option>
            </select>
            <FluentButton
              v-if="item.configured"
              type="button"
              tone="danger"
              size="small"
              :busy="busy === item.kind"
              :disabled="busy !== null"
              @click="removeCredentials(item.kind)"
              >{{ t("signingAppleRemove") }}</FluentButton
            >
          </div>
        </li>
      </ul>

      <ul v-if="status.profiles.length" class="team-list" :aria-label="t('signingAppleProfiles')">
        <li v-for="profile in status.profiles" :key="profile.bundleId">
          <div>
            <strong>{{ profile.bundleId }}</strong>
            <span class="row-meta">
              {{ t(PROFILE_SOURCE_KEYS[profile.source]) }}
              <template v-if="profile.expiresAt">
                · {{ t("signingAppleExpires", { date: d(profile.expiresAt, "long") }) }}</template
              >
            </span>
          </div>
          <FluentButton
            type="button"
            tone="danger"
            size="small"
            :aria-label="`${t('signingAppleRemove')} ${profile.bundleId}`"
            :busy="busy === `profile:${profile.bundleId}`"
            :disabled="busy !== null"
            @click="removeProfile(profile.bundleId)"
            >{{ t("signingAppleRemove") }}</FluentButton
          >
        </li>
      </ul>
      <div class="team-profile-upload">
        <TextField
          v-model="bundleId"
          autocomplete="off"
          spellcheck="false"
          maxlength="255"
          :placeholder="t('signingAppleBundlePlaceholder')"
          :disabled="busy !== null"
          >{{ t("signingAppleBundleId") }}</TextField
        >
        <label
          class="btn file-button"
          :aria-disabled="busy !== null || !bundleId.trim()"
          :aria-busy="busy === 'profile'"
        >
          {{ t("signingAppleProfileUpload") }}
          <input
            class="visually-hidden"
            type="file"
            accept=".mobileprovision"
            :disabled="busy !== null || !bundleId.trim()"
            @change="installProfile"
          />
        </label>
      </div>
    </template>
  </section>
</template>

<style scoped>
.team-card {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4);
}
.team-card h3 {
  margin: 0;
}
.team-form {
  display: grid;
  gap: var(--space-3);
}
.team-id {
  max-width: 14rem;
}
.team-prefix {
  max-width: 28rem;
}
.team-workflow {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) minmax(0, 1fr);
  gap: var(--space-3);
  min-width: 0;
  margin: 0;
  padding: var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius-md);
}
.team-workflow legend {
  padding: 0 var(--space-1);
  font-weight: var(--font-weight-semibold);
}
.team-form > button {
  justify-self: start;
}
.team-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.team-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-top: 1px solid var(--border-muted);
}
.team-list li:first-child {
  border-top: 0;
}
.team-list .row-meta {
  display: inline-flex;
  margin: 0 0 0 var(--space-3);
}
.team-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.team-import {
  max-width: 14rem;
}
.team-profile-upload {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  max-width: 38rem;
}
.team-profile-upload :deep(.text-field) {
  flex: 1 1 14rem;
  width: auto;
}
.file-button {
  position: relative;
  cursor: pointer;
}
.file-button:has(input:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.file-button[aria-disabled="true"] {
  color: var(--fg-muted);
  opacity: 0.6;
  cursor: not-allowed;
}
@media (max-width: 700px) {
  .team-workflow {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
