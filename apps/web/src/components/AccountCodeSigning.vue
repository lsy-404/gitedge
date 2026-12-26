<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import {
  SIGNING_RETENTION_MS,
  SIGNING_UPLOAD_SOURCE,
  SigningIosDistributionModeSchema,
} from "../../../../packages/contracts/src/signing";
import type {
  SigningRequestEntry,
  SigningRequest,
  SigningIosDistribution,
  SigningIosDistributionMode,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import type { BadgeTone } from "../lib/tasks";
import NoticeBar from "./NoticeBar.vue";
import SelectField from "./SelectField.vue";
import StatusBadge from "./StatusBadge.vue";
import StatusState from "./StatusState.vue";

const { t, d } = useI18n();
const entries = ref<SigningRequestEntry[]>([]);
const truncated = ref(false);
const loading = ref(true);
const error = ref("");
const distribution = ref<{
  request: SigningRequest;
  share: string;
  data: SigningIosDistribution;
} | null>(null);
const distributionLoading = ref("");
const distributionMode = ref<SigningIosDistributionMode>("testflight-internal");
const panel = ref<HTMLElement>();
const copiedCommand = ref("");
const distributionModes = SigningIosDistributionModeSchema.options;
const distributionLabels = computed<Record<SigningIosDistributionMode, string>>(() => ({
  development: t("iosDistributionMode_development"),
  "ad-hoc": t("iosDistributionMode_ad-hoc"),
  "testflight-internal": t("iosDistributionMode_testflight-internal"),
  "testflight-external": t("iosDistributionMode_testflight-external"),
  "app-store": t("iosDistributionMode_app-store"),
}));
const distributionHints = computed<Record<SigningIosDistributionMode, string>>(() => ({
  development: t("iosDistributionHint_development"),
  "ad-hoc": t("iosDistributionHint_ad-hoc"),
  "testflight-internal": t("iosDistributionHint_testflight-internal"),
  "testflight-external": t("iosDistributionHint_testflight-external"),
  "app-store": t("iosDistributionHint_app-store"),
}));
const configName = computed(
  () => `gitedge-ios-${distribution.value?.request.id}-${distributionMode.value}.json`
);
const distributionCommand = computed(() => {
  const archive = distributionMode.value === "development" ? "" : " ORIGINAL.xcarchive";
  const upload = distributionMode.value.startsWith("testflight-") ? " --upload" : "";
  return `bash gitedge-ios.sh ${configName.value} APP.ipa${archive}${upload}`;
});
let controller: AbortController | null = null;

async function openDistribution(request: SigningRequest, share: string): Promise<void> {
  if (distributionLoading.value) return;
  distributionLoading.value = request.id;
  distribution.value = null;
  error.value = "";
  try {
    const data = await api.signingIosDistribution(request.id, request.repositoryId);
    distributionMode.value = "testflight-internal";
    copiedCommand.value = "";
    distribution.value = { request, share, data };
    await nextTick();
    panel.value?.focus({ preventScroll: true });
    panel.value?.scrollIntoView({ block: "nearest" });
  } catch (cause) {
    error.value = errorMessage(cause, t);
  } finally {
    distributionLoading.value = "";
  }
}

function downloadDistribution(): void {
  if (!distribution.value) return;
  const blob = new Blob(
    [JSON.stringify({ ...distribution.value.data, mode: distributionMode.value }, null, 2) + "\n"],
    { type: "application/json" }
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = configName.value;
  link.click();
  URL.revokeObjectURL(url);
}

async function copyCommand(): Promise<void> {
  try {
    const command = distributionCommand.value;
    await navigator.clipboard.writeText(command);
    copiedCommand.value = command;
  } catch {
    error.value = t("copyFailed");
  }
}

const TONES: Record<SigningRequest["state"], BadgeTone> = {
  accepted: "neutral",
  awaiting_source: "neutral",
  queued: "warning",
  running: "brand",
  succeeded: "success",
  failed: "danger",
  cancelled: "done",
};

const copied = ref("");
let copiedTimer: number | undefined;

const fileUrl = (share: string) => `${window.location.origin}${share}/file`;
const installUrl = (share: string) =>
  `itms-services://?action=download-manifest&url=${encodeURIComponent(
    `${window.location.origin}${share}/manifest.plist`
  )}`;

const shareUrl = (request: SigningRequest, share: string) =>
  request.stage === "ios_sign" ? `${window.location.origin}${share}/install` : fileUrl(share);

async function copyLink(request: SigningRequest, share: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(shareUrl(request, share));
    copied.value = request.id;
    window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => (copied.value = ""), 2000);
  } catch {
    error.value = t("copyFailed");
  }
}

function availableUntil(request: SigningRequest): number | null {
  if (request.state !== "succeeded" || request.completedAt === null) return null;
  const until = request.completedAt + SIGNING_RETENTION_MS;
  return until > Date.now() ? until : null;
}

async function load(): Promise<void> {
  controller?.abort();
  distribution.value = null;
  const current = new AbortController();
  controller = current;
  loading.value = true;
  error.value = "";
  try {
    const result = await api.recentSigningRequests(current.signal);
    if (current.signal.aborted) return;
    entries.value = result.requests;
    truncated.value = result.truncated;
  } catch (cause) {
    if (!current.signal.aborted) error.value = errorMessage(cause, t);
  } finally {
    if (controller === current) loading.value = false;
  }
}

onMounted(load);
onUnmounted(() => {
  controller?.abort();
  window.clearTimeout(copiedTimer);
});
</script>

<template>
  <section class="settings-panel">
    <header class="settings-header">
      <div>
        <h2>{{ t("settingsCodeSigning") }}</h2>
        <p>{{ t("codeSigningDescription") }}</p>
      </div>
      <div class="settings-actions">
        <RouterLink
          class="btn"
          :to="{ path: '/settings/account', query: { section: 'runners' } }"
          >{{ t("codeSigningManage") }}</RouterLink
        >
        <FluentButton type="button" tone="subtle" :busy="loading" @click="load">
          {{ t("refresh") }}
        </FluentButton>
      </div>
    </header>
    <NoticeBar v-if="error" intent="error">{{ error }}</NoticeBar>
    <div v-if="loading && !entries.length" class="box"><StatusState :loading="true" /></div>
    <section
      v-else-if="!error || entries.length"
      class="box"
      :aria-label="t('settingsCodeSigning')"
    >
      <p v-if="!entries.length" class="settings-empty">{{ t("codeSigningEmpty") }}</p>
      <ul v-else class="settings-list">
        <li
          v-for="{ request, submission, failure, share } in entries"
          :key="request.id"
          class="box-row settings-item"
        >
          <div class="settings-item-copy">
            <div class="row-title">
              {{ request.profile }}
              <StatusBadge :tone="TONES[request.state]">{{
                t(`codeSigningState_${request.state}`)
              }}</StatusBadge>
            </div>
            <div class="row-meta">
              <span>{{ t(`runnerSigningPlatform_${request.platform}`) }}</span>
              <span>{{ t("codeSigningVersion", { version: submission.version }) }}</span>
              <span>{{ t(`codeSigningStage_${request.stage}`) }}</span>
            </div>
            <div class="row-meta">
              <span>{{ t("codeSigningCreated") }} · {{ d(request.createdAt, "long") }}</span>
              <span v-if="request.completedAt !== null"
                >{{ t("codeSigningCompleted") }} · {{ d(request.completedAt, "long") }}</span
              >
              <span v-if="availableUntil(request) !== null"
                >{{ t("codeSigningAvailableUntil") }} ·
                {{ d(availableUntil(request)!, "long") }}</span
              >
            </div>
            <div v-if="failure" class="row-meta">
              {{ t("codeSigningFailure") }} · {{ failure.reason
              }}<template v-if="failure.detail"> · {{ failure.detail }}</template>
            </div>
          </div>
          <div v-if="share" class="settings-actions">
            <a
              v-if="request.stage === 'ios_sign'"
              class="btn btn-sm btn-primary"
              :href="installUrl(share)"
              >{{ t("codeSigningInstall") }}</a
            >
            <a class="btn btn-sm" :href="fileUrl(share)" download>{{ t("codeSigningDownload") }}</a>
            <FluentButton
              v-if="
                request.stage === 'ios_sign' &&
                request.state === 'succeeded' &&
                availableUntil(request) !== null &&
                submission.sourceRepositoryId !== SIGNING_UPLOAD_SOURCE
              "
              type="button"
              size="small"
              :busy="distributionLoading === request.id"
              :disabled="!!distributionLoading"
              @click="openDistribution(request, share)"
              >{{ t("iosDistribution") }}</FluentButton
            >
            <FluentButton type="button" size="small" @click="copyLink(request, share)">{{
              copied === request.id
                ? t("codeSigningLinkCopied")
                : request.stage === "ios_sign"
                  ? t("codeSigningCopyInstallLink")
                  : t("codeSigningCopyLink")
            }}</FluentButton>
          </div>
        </li>
      </ul>
      <p v-if="truncated" class="row-meta">
        {{ t("codeSigningTruncated", { count: entries.length }) }}
      </p>
    </section>
    <section
      v-if="distribution"
      ref="panel"
      tabindex="-1"
      class="box distribution-panel"
      :aria-label="t('iosDistribution')"
    >
      <div class="box-header">
        <strong>{{ t("iosDistribution") }}</strong
        ><FluentButton type="button" tone="subtle" @click="distribution = null">{{
          t("close")
        }}</FluentButton>
      </div>
      <div class="distribution-content">
        <div class="row-meta">
          <span>Bundle ID · {{ distribution.data.bundleId }}</span
          ><span>{{ t("codeSigningVersion", { version: distribution.data.version }) }}</span
          ><span>{{ t("signingAppleTeamId") }} · {{ distribution.data.teamId }}</span>
        </div>
        <SelectField v-model="distributionMode" :label="t('iosDistributionMode')">
          <option v-for="mode in distributionModes" :key="mode" :value="mode">
            {{ distributionLabels[mode] }}
          </option>
        </SelectField>
        <p>{{ distributionHints[distributionMode] }}</p>
        <div class="settings-actions">
          <FluentButton type="button" @click="downloadDistribution">{{
            t("iosDistributionConfig")
          }}</FluentButton
          ><a class="btn" :href="fileUrl(distribution.share)" download>{{
            t("iosDistributionIpa")
          }}</a
          ><a class="btn" href="/gitedge-ios.sh" download>{{ t("iosDistributionTool") }}</a>
        </div>
        <p>{{ t("iosDistributionCommandHint") }}</p>
        <div class="distribution-command">
          <code>{{ distributionCommand }}</code
          ><FluentButton type="button" size="small" @click="copyCommand">{{
            copiedCommand === distributionCommand
              ? t("settingsCopied")
              : t("iosDistributionCopyCommand")
          }}</FluentButton>
        </div>
      </div>
    </section>
  </section>
</template>

<style scoped>
.distribution-panel {
  margin-top: var(--space-4);
}
.distribution-content {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
}
.distribution-content p {
  margin: 0;
}
.distribution-command {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-wrap: wrap;
}
.distribution-command code {
  overflow-wrap: anywhere;
}
</style>
