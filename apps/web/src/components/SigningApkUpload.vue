<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import {
  SIGNING_IPA_MAX_BYTES,
  SigningApkUploadInputSchema,
} from "../../../../packages/contracts/src/signing";
import type { SigningProfileMetadata } from "../../../../packages/contracts/src/signing";
import { api, errorMessage, formatBytes } from "../lib/api";
import { sha256Hex } from "../lib/signingIpa";
import { useSigningAction } from "../lib/signingAction";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import SelectField from "./SelectField.vue";
import TextField from "./TextField.vue";

const props = defineProps<{ repositoryId: string; active: boolean }>();
const emit = defineEmits<{ history: [] }>();
const { t } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const profiles = ref<SigningProfileMetadata[]>([]);
const revision = ref("");
const version = ref("");
const file = ref<File | null>(null);
const formError = ref("");
const loadError = ref("");
const loading = ref(true);
const phase = ref<"idle" | "hashing" | "uploading" | "queued" | "failed" | "cancelled">("idle");
const upload = ref({ part: 0, count: 0 });
let controller: AbortController | null = null;
const selected = computed(() =>
  profiles.value.find((profile) => profile.revision === revision.value)
);

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  loadError.value = "";
  try {
    const response = await api.signingProfiles(props.repositoryId, current.signal);
    if (!current.signal.aborted)
      profiles.value = response.profiles.filter(
        (profile) => profile.enabled && profile.platform === "android" && profile.android
      );
  } catch (cause) {
    if (!current.signal.aborted) loadError.value = errorMessage(cause, t);
  } finally {
    if (!current.signal.aborted) loading.value = false;
  }
}
function select(event: Event): void {
  const input = event.currentTarget;
  if (input instanceof HTMLInputElement) file.value = input.files?.[0] ?? null;
  formError.value = "";
}
function submit(): Promise<void> {
  const apk = file.value,
    profile = selected.value;
  if (!apk || !/\.apk$/i.test(apk.name)) {
    formError.value = t("signingApkNotApk");
    return Promise.resolve();
  }
  if (!apk.size || apk.size > SIGNING_IPA_MAX_BYTES) {
    formError.value = t("signingIpaTooLarge", { limit: formatBytes(SIGNING_IPA_MAX_BYTES) });
    return Promise.resolve();
  }
  if (!profile || !SigningApkUploadInputSchema.shape.version.safeParse(version.value).success) {
    formError.value = t("signingApkInvalid");
    return Promise.resolve();
  }
  formError.value = "";
  return run("apk", async () => {
    try {
      phase.value = "hashing";
      const digest = await sha256Hex(await apk.arrayBuffer());
      const input = SigningApkUploadInputSchema.parse({
        profile: profile.name,
        revision: profile.revision,
        version: version.value,
        sourceDigest: `sha256:${digest}`,
        sourceSize: apk.size,
      });
      const accepted = await api.submitSigningApk(props.repositoryId, input);
      const { partSize, partCount, receivedParts } = accepted.source;
      phase.value = "uploading";
      for (let part = 1; part <= partCount; part++) {
        upload.value = { part, count: partCount };
        if (receivedParts.includes(part)) continue;
        const start = (part - 1) * partSize,
          size = Math.min(partSize, apk.size - start);
        const slice = apk.slice(start, start + size);
        const partDigest = await sha256Hex(await slice.arrayBuffer());
        await api.uploadSigningSourcePart(
          props.repositoryId,
          accepted.request.id,
          part,
          { start, size, total: apk.size },
          `sha256:${partDigest}`,
          slice
        );
      }
      const completed = await api.completeSigningSource(props.repositoryId, accepted.request.id);
      phase.value =
        completed.request.state === "failed" || completed.request.state === "cancelled"
          ? completed.request.state
          : "queued";
      file.value = null;
    } catch (cause) {
      phase.value = "idle";
      throw cause;
    }
  });
}
watch(
  () => props.active,
  (active) => {
    if (active) void load();
  },
  { immediate: true }
);
onUnmounted(() => controller?.abort());
</script>
<template>
  <section class="box apk-card" :aria-label="t('signingApkTitle')">
    <header>
      <h3>{{ t("signingApkTitle") }}</h3>
      <p>{{ t("signingApkDescription") }}</p>
    </header>
    <NoticeBar v-if="loadError || actionError || formError" intent="error">{{
      loadError || actionError || formError
    }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <p v-if="!loading && !loadError && !profiles.length" class="row-meta">
      {{ t("signingApkNoProfiles") }}
    </p>
    <form v-if="phase === 'idle' && profiles.length" class="apk-form" @submit.prevent="submit">
      <SelectField
        v-model="revision"
        :label="t('signingApkProfile')"
        required
        :disabled="busy !== null"
      >
        <option value="" disabled>{{ t("signingApkChooseProfile") }}</option>
        <option v-for="profile in profiles" :key="profile.revision" :value="profile.revision">
          {{ profile.name }}
        </option>
      </SelectField>
      <div v-if="selected?.android" class="row-meta apk-details">
        <span>{{ t("signingApkPackage") }}: {{ selected.android.package_name }}</span>
        <span
          >{{ t("signingApkCertificate") }}:
          <code>{{ selected.android.certificate_sha256 }}</code></span
        >
      </div>
      <TextField
        v-model="version"
        autocomplete="off"
        spellcheck="false"
        maxlength="64"
        required
        :disabled="busy !== null"
        placeholder="1.0.0"
        >{{ t("signingApkVersion") }}</TextField
      >
      <label class="apk-file"
        ><span>{{ t("signingApkFile") }}</span
        ><input
          type="file"
          accept=".apk,application/vnd.android.package-archive"
          required
          :disabled="busy !== null"
          @change="select"
      /></label>
      <FluentButton type="submit" tone="primary" :busy="busy !== null" :disabled="busy !== null">{{
        t("signingIpaSubmit")
      }}</FluentButton>
    </form>
    <div v-else-if="phase !== 'idle'" class="apk-status" role="status" aria-live="polite">
      <strong>{{
        phase === "hashing"
          ? t("signingIpaHashing")
          : phase === "uploading"
            ? t("signingIpaUploading", upload)
            : phase === "failed"
              ? t("signingIpaFailed")
              : phase === "cancelled"
                ? t("signingIpaCancelled")
                : t("signingApkQueued")
      }}</strong>
      <progress
        v-if="phase === 'hashing' || phase === 'uploading'"
        class="progress-bar"
        :aria-label="t('signingIpaProgress')"
        :value="phase === 'uploading' ? upload.part - 1 : undefined"
        :max="phase === 'uploading' ? upload.count : undefined"
      ></progress>
      <template v-if="phase === 'queued' || phase === 'failed' || phase === 'cancelled'"
        ><FluentButton type="button" @click="emit('history')">{{
          t("signingApkHistory")
        }}</FluentButton
        ><FluentButton type="button" @click="phase = 'idle'">{{
          t("signingIpaReset")
        }}</FluentButton></template
      >
    </div>
  </section>
</template>
<style scoped>
.apk-card {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4);
  min-width: 0;
}
.apk-card h3,
.apk-card p {
  margin: 0;
}
.apk-form,
.apk-status {
  display: grid;
  gap: var(--space-3);
  justify-items: start;
  min-width: 0;
}
.apk-form > * {
  max-width: 100%;
}
.apk-details {
  display: grid;
  overflow-wrap: anywhere;
  gap: var(--space-1);
}
.apk-file {
  display: grid;
  gap: var(--space-1);
}
.apk-file input {
  max-width: 100%;
}
</style>
