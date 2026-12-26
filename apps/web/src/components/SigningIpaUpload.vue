<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import {
  SIGNING_IPA_MAX_BYTES,
  SigningIpaUploadInputSchema,
} from "../../../../packages/contracts/src/signing";
import type { SigningRequest } from "../../../../packages/contracts/src/signing";
import { api, errorMessage, formatBytes } from "../lib/api";
import { sha256Hex } from "../lib/signingIpa";
import { useSigningAction } from "../lib/signingAction";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import TextField from "./TextField.vue";

type Phase = "idle" | "hashing" | "uploading" | "signing" | "succeeded" | "failed" | "cancelled";

const POLL_MS = 5000;

const props = defineProps<{ repositoryId: string }>();
const { t } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const file = ref<File | null>(null);
const bundleId = ref("");
const formError = ref("");
const pollError = ref("");
const phase = ref<Phase>("idle");
const upload = ref({ part: 0, count: 0 });
const requestId = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

const working = computed(() => phase.value === "hashing" || phase.value === "uploading");
const active = computed(() => phase.value !== "idle");
const finished = computed(() => ["succeeded", "failed", "cancelled"].includes(phase.value));
const downloadUrl = computed(() => api.signingDownloadUrl(props.repositoryId, requestId.value));
const statusText = computed(() => {
  switch (phase.value) {
    case "hashing":
      return t("signingIpaHashing");
    case "uploading":
      return t("signingIpaUploading", { part: upload.value.part, count: upload.value.count });
    case "signing":
      return t("signingIpaSigning");
    case "succeeded":
      return t("signingIpaSucceeded");
    case "failed":
      return t("signingIpaFailed");
    case "cancelled":
      return t("signingIpaCancelled");
    default:
      return "";
  }
});

function select(event: Event): void {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  file.value = input.files?.[0] ?? null;
  formError.value = "";
}

function apply(state: SigningRequest["state"]): boolean {
  if (state === "succeeded" || state === "failed" || state === "cancelled") {
    phase.value = state;
    return true;
  }
  phase.value = "signing";
  return false;
}

function schedulePoll(): void {
  timer = setTimeout(() => void poll(), POLL_MS);
}

async function poll(): Promise<void> {
  try {
    const state = await api.signingRequestStatus(props.repositoryId, requestId.value);
    if (disposed) return;
    pollError.value = "";
    if (!apply(state.state)) schedulePoll();
  } catch (cause) {
    if (disposed) return;
    pollError.value = errorMessage(cause, t);
    schedulePoll();
  }
}

function submit(): Promise<void> {
  const selected = file.value;
  if (!selected || !/\.ipa$/i.test(selected.name)) {
    formError.value = t("signingIpaNotIpa");
    return Promise.resolve();
  }
  if (selected.size > SIGNING_IPA_MAX_BYTES) {
    formError.value = t("signingIpaTooLarge", { limit: formatBytes(SIGNING_IPA_MAX_BYTES) });
    return Promise.resolve();
  }
  const id = bundleId.value.trim() || undefined;
  const shape = SigningIpaUploadInputSchema.shape.bundleId.safeParse(id);
  if (!shape.success) {
    formError.value = t("signingIpaBundleInvalid");
    return Promise.resolve();
  }
  formError.value = "";
  pollError.value = "";
  return run("ipa", async () => {
    try {
      phase.value = "hashing";
      const digest = await sha256Hex(await selected.arrayBuffer());
      const accepted = await api.submitSigningIpa(props.repositoryId, {
        ...(shape.data && { bundleId: shape.data }),
        sourceDigest: `sha256:${digest}`,
        sourceSize: selected.size,
      });
      const { partSize, partCount, receivedParts } = accepted.source;
      requestId.value = accepted.request.id;
      phase.value = "uploading";
      for (let part = 1; part <= partCount; part++) {
        upload.value = { part, count: partCount };
        if (receivedParts.includes(part)) continue;
        const start = (part - 1) * partSize;
        const size = Math.min(partSize, selected.size - start);
        const slice = selected.slice(start, start + size);
        const partDigest = await sha256Hex(await slice.arrayBuffer());
        await api.uploadSigningSourcePart(
          props.repositoryId,
          accepted.request.id,
          part,
          { start, size, total: selected.size },
          `sha256:${partDigest}`,
          slice
        );
      }
      const completed = await api.completeSigningSource(props.repositoryId, accepted.request.id);
      if (!apply(completed.request.state)) schedulePoll();
    } catch (cause) {
      phase.value = "idle";
      throw cause;
    }
  });
}

function reset(): void {
  clearTimeout(timer);
  phase.value = "idle";
  requestId.value = "";
  pollError.value = "";
  file.value = null;
}

onUnmounted(() => {
  disposed = true;
  clearTimeout(timer);
});
</script>

<template>
  <section class="box ipa-card" :aria-label="t('signingIpaTitle')">
    <header>
      <h3>{{ t("signingIpaTitle") }}</h3>
      <p>{{ t("signingIpaDescription") }}</p>
    </header>
    <NoticeBar v-if="actionError || formError || pollError" intent="error">{{
      actionError || formError || pollError
    }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <form v-if="!active" class="ipa-form" @submit.prevent="submit">
      <label class="ipa-file">
        <span>{{ t("signingIpaFile") }}</span>
        <input type="file" accept=".ipa" required :disabled="busy !== null" @change="select" />
      </label>
      <TextField
        v-model="bundleId"
        autocomplete="off"
        spellcheck="false"
        maxlength="255"
        :placeholder="t('signingIpaBundleAutomatic')"
        :disabled="busy !== null"
        >{{ t("signingIpaBundleId") }}</TextField
      >
      <FluentButton type="submit" tone="primary" :busy="busy !== null" :disabled="busy !== null">{{
        t("signingIpaSubmit")
      }}</FluentButton>
    </form>
    <div v-else class="ipa-status" role="status" aria-live="polite">
      <strong>{{ statusText }}</strong>
      <progress
        v-if="!finished"
        class="progress-bar"
        :aria-label="t('signingIpaProgress')"
        :value="phase === 'uploading' ? upload.part - 1 : undefined"
        :max="phase === 'uploading' ? upload.count : undefined"
      ></progress>
      <div v-if="phase === 'succeeded'" class="ipa-result">
        <a class="btn btn-primary" :href="downloadUrl" download>{{ t("signingIpaDownload") }}</a>
        <span class="row-meta">{{ t("signingIpaDownloadHint") }}</span>
      </div>
      <FluentButton v-if="finished" type="button" :disabled="working" @click="reset">{{
        t("signingIpaReset")
      }}</FluentButton>
    </div>
  </section>
</template>

<style scoped>
.ipa-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  padding: var(--space-4);
}
.ipa-card h3,
.ipa-card p {
  margin: 0;
}
.ipa-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  align-items: end;
  gap: var(--space-3);
}
.ipa-form > *,
.ipa-file input {
  min-width: 0;
  max-width: 100%;
}
@media (max-width: 1050px) {
  .ipa-form {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ipa-form > button {
  justify-self: start;
}
.ipa-file {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-1);
}
.ipa-status {
  display: grid;
  gap: var(--space-3);
  justify-items: start;
}
.ipa-result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}
</style>
