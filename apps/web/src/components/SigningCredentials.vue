<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type {
  SigningCredentialKind,
  SigningCredentialsStatus,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import { readCredentialFile } from "../lib/runnerSigning";
import { useSigningAction } from "../lib/signingAction";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";

const KIND_KEYS: Record<SigningCredentialKind, string> = {
  "apple-development": "signingAppleKind_development",
  "apple-developer-id": "signingAppleKind_developerId",
  "apple-connect": "signingAppleKind_connect",
  windows: "signingCredentialKind_windows",
  android: "signingCredentialKind_android",
};

const props = defineProps<{ repositoryId: string }>();
const { t, d } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const status = ref<SigningCredentialsStatus | null>(null);
const loadError = ref("");
const formError = ref("");
let controller: AbortController | null = null;

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loadError.value = "";
  try {
    const result = await api.signingCredentials(props.repositoryId, current.signal);
    if (!current.signal.aborted) status.value = result;
  } catch (cause) {
    if (!current.signal.aborted) loadError.value = errorMessage(cause, t);
  }
}

type CredentialItem = SigningCredentialsStatus["credentials"][number];
const itemKey = (item: CredentialItem) => `${item.kind}:${item.profile?.revision ?? "account"}`;
const profileScope = (item: CredentialItem) =>
  item.profile ? { profile: item.profile.name, revision: item.profile.revision } : undefined;

async function install(item: CredentialItem, event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (
    item.kind === "android" &&
    !item.profile &&
    item.configured &&
    !window.confirm(t("signingAndroidGlobalReplaceConfirm"))
  )
    return;
  let credentials: Record<string, unknown>;
  try {
    credentials = await readCredentialFile(file);
  } catch {
    formError.value = t("runnerSigningCredentialsFileInvalid");
    return;
  }
  formError.value = "";
  await run(itemKey(item), async () => {
    status.value = await api.installSigningCredential(
      props.repositoryId,
      item.kind,
      credentials,
      profileScope(item)
    );
  });
}

function remove(item: CredentialItem): Promise<void> {
  if (busy.value || !window.confirm(t("runnerSigningCredentialsRemoveConfirm")))
    return Promise.resolve();
  return run(itemKey(item), async () => {
    status.value = await api.removeSigningCredential(
      props.repositoryId,
      item.kind,
      profileScope(item)
    );
  });
}

onMounted(() => void load());
onUnmounted(() => controller?.abort());
</script>

<template>
  <section
    class="box credentials-card"
    :aria-label="t('signingCredentialsTitle')"
    :aria-busy="!status && !loadError"
  >
    <h3>{{ t("signingCredentialsTitle") }}</h3>
    <p class="row-meta">{{ t("signingCredentialsDescription") }}</p>
    <NoticeBar v-if="loadError" intent="error">{{ loadError }}</NoticeBar>
    <NoticeBar v-if="actionError || formError" intent="error">{{
      actionError || formError
    }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <ul v-if="status" class="credentials-list" :aria-label="t('signingCredentialsTitle')">
      <li v-for="item in status.credentials" :key="itemKey(item)">
        <div>
          <strong>{{ t(KIND_KEYS[item.kind]) }}</strong>
          <span v-if="item.profile" class="row-meta"
            >{{ t("signingAndroidProfileCredential", { profile: item.profile.name }) }} ·
            {{ item.profile.packageName }} · <code>{{ item.profile.certificateSha256 }}</code></span
          >
          <span v-else-if="item.kind === 'android'" class="row-meta">{{
            t("signingAndroidGlobalCredential")
          }}</span>
          <span class="row-meta">
            {{
              item.configured
                ? t("runnerSigningCredentialConfigured")
                : t("runnerSigningCredentialMissing")
            }}<template v-if="item.updatedAt"> · {{ d(item.updatedAt, "long") }}</template>
          </span>
        </div>
        <div class="credentials-actions">
          <label class="btn btn-sm file-button" :aria-disabled="busy !== null">
            {{ t("signingAppleUpload") }}
            <input
              class="visually-hidden"
              type="file"
              accept="application/json,.json"
              :aria-label="`${t('signingAppleUpload')} ${item.profile ? t('signingAndroidProfileCredential', { profile: item.profile.name }) : t(KIND_KEYS[item.kind])}`"
              :disabled="busy !== null"
              @change="install(item, $event)"
            />
          </label>
          <FluentButton
            v-if="item.configured"
            type="button"
            tone="danger"
            size="small"
            :aria-label="`${t('signingAppleRemove')} ${item.profile ? t('signingAndroidProfileCredential', { profile: item.profile.name }) : t(KIND_KEYS[item.kind])}`"
            :busy="busy === itemKey(item)"
            :disabled="busy !== null"
            @click="remove(item)"
            >{{ t("signingAppleRemove") }}</FluentButton
          >
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.credentials-card {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4);
}
.credentials-card h3,
.credentials-card p {
  margin: 0;
}
.credentials-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.credentials-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-top: 1px solid var(--border-muted);
}
.credentials-list li:first-child {
  border-top: 0;
}
.credentials-list li > div:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.credentials-list .row-meta {
  display: inline-flex;
  margin: 0 0 0 var(--space-3);
}
.credentials-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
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
</style>
