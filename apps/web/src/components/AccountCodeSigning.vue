<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { FluentButton } from "@platform-kit/fluent/vue";
import {
  SIGNING_RETENTION_MS,
  SIGNING_UPLOAD_SOURCE,
  SigningRequestStateSchema,
  type SigningRequestEntry,
  type SigningRequest,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import type { BadgeTone } from "../lib/tasks";
import AppIcon from "./AppIcon.vue";
import NoticeBar from "./NoticeBar.vue";
import SelectField from "./SelectField.vue";
import SigningDistribution from "./SigningDistribution.vue";
import SigningExtension from "./SigningExtension.vue";
import SigningTestFlight from "./SigningTestFlight.vue";
import StatusBadge from "./StatusBadge.vue";
import StatusState from "./StatusState.vue";

const emit = defineEmits<{ upload: [] }>();

type Detail = { id: string; kind: "flight" | "distribution" };

const { t, d } = useI18n();
const route = useRoute();
const router = useRouter();
const profile = computed(() =>
  typeof route.query.profile === "string" ? route.query.profile : ""
);
const entries = ref<SigningRequestEntry[]>([]);
const truncated = ref(false);
const loading = ref(true);
const error = ref("");
const search = ref("");
const state = ref("");
const detail = ref<Detail | null>(null);
const locked = ref(false);
let trigger: HTMLElement | null = null;
let controller: AbortController | null = null;

const visibleEntries = computed(() => {
  const term = search.value.trim().toLowerCase();
  return entries.value.filter(
    ({ request, submission }) =>
      (!profile.value || request.profile === profile.value) &&
      (!state.value || request.state === state.value) &&
      (!term ||
        [request.profile, submission.version, t(`runnerSigningPlatform_${request.platform}`)].some(
          (value) => value.toLowerCase().includes(term)
        ))
  );
});

function clearFilters(): void {
  search.value = "";
  state.value = "";
  if (profile.value) void router.replace({ query: { section: "code-signing" } });
}

watch([profile, search, state], () => {
  detail.value = null;
  locked.value = false;
  trigger = null;
});

function supportsDistribution({ request, submission }: SigningRequestEntry): boolean {
  return (
    request.stage === "ios_sign" &&
    request.state === "succeeded" &&
    submission.sourceRepositoryId !== SIGNING_UPLOAD_SOURCE
  );
}

function isOpen(id: string, kind: Detail["kind"]): boolean {
  return detail.value?.id === id && detail.value.kind === kind;
}

function closeDetail(): void {
  if (locked.value) return;
  detail.value = null;
  trigger?.focus({ preventScroll: true });
  trigger = null;
}

async function toggleDetail(event: Event, id: string, kind: Detail["kind"]): Promise<void> {
  if (locked.value || loading.value) return;
  if (isOpen(id, kind)) return closeDetail();
  trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  detail.value = { id, kind };
  await nextTick();
  const panel = document.getElementById("signing-detail");
  panel?.focus({ preventScroll: true });
  panel?.scrollIntoView({ block: "nearest" });
}

function linkLabel(request: SigningRequest): string {
  if (copied.value === request.id) return t("codeSigningLinkCopied");
  return request.stage === "ios_sign" ? t("codeSigningCopyInstallLink") : t("codeSigningCopyLink");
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
  if (locked.value) return;
  controller?.abort();
  detail.value = null;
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

defineExpose({ refresh: load });

onMounted(load);
onUnmounted(() => {
  controller?.abort();
  window.clearTimeout(copiedTimer);
});
</script>

<template>
  <SigningExtension />
  <section class="box signing-history" :aria-label="t('settingsCodeSigning')">
    <div class="box-header">
      <h3>{{ t("codeSigningHistory") }}</h3>
      <span v-if="entries.length" class="tab-count" aria-live="polite">{{
        visibleEntries.length
      }}</span>
      <div class="settings-actions box-header-end">
        <FluentButton type="button" size="small" @click="emit('upload')">{{
          t("signingApkTitle")
        }}</FluentButton>
        <RouterLink
          class="btn btn-sm"
          :to="{ path: '/settings/account', query: { section: 'runners', tab: 'services' } }"
        >
          <AppIcon name="settings" :size="14" />{{ t("codeSigningManage") }}
        </RouterLink>
        <FluentButton
          type="button"
          tone="subtle"
          size="small"
          :busy="loading"
          :disabled="locked"
          @click="load"
        >
          {{ t("refresh") }}
        </FluentButton>
      </div>
    </div>
    <div v-if="entries.length || profile" class="signing-filters">
      <FluentButton
        v-if="profile"
        class="profile-filter"
        size="small"
        type="button"
        :aria-label="t('codeSigningClear')"
        :disabled="locked"
        @click="clearFilters"
      >
        {{ profile }}<AppIcon name="close" :size="14" />
      </FluentButton>
      <label class="search-field">
        <AppIcon name="search" />
        <input
          v-model="search"
          type="search"
          :disabled="locked"
          :placeholder="t('codeSigningSearch')"
          :aria-label="t('codeSigningSearch')"
        />
      </label>
      <SelectField v-model="state" :disabled="locked" :label="t('codeSigningStatus')">
        <option value="">{{ t("codeSigningAll") }}</option>
        <option v-for="option in SigningRequestStateSchema.options" :key="option" :value="option">
          {{ t(`codeSigningState_${option}`) }}
        </option>
      </SelectField>
    </div>
    <NoticeBar v-if="error && entries.length" intent="error">{{ error }}</NoticeBar>
    <StatusState
      v-if="!entries.length"
      :loading="loading"
      :error="error"
      :empty="true"
      @retry="load"
    >
      <template #empty>{{ t("codeSigningEmpty") }}</template>
    </StatusState>
    <StatusState v-else-if="!visibleEntries.length" empty>
      <template #empty>
        {{ t("codeSigningNoMatch") }}
        <FluentButton type="button" size="small" @click="clearFilters">{{
          t("codeSigningClear")
        }}</FluentButton>
      </template>
    </StatusState>
    <ul v-else class="settings-list">
      <li v-for="entry in visibleEntries" :key="entry.request.id" class="box-row settings-item">
        <div class="settings-item-copy">
          <div class="row-title">
            <span>{{ entry.request.profile }}</span>
            <span class="signing-version">{{
              t("codeSigningVersion", { version: entry.submission.version })
            }}</span>
            <StatusBadge :tone="TONES[entry.request.state]">{{
              t(`codeSigningState_${entry.request.state}`)
            }}</StatusBadge>
          </div>
          <div class="row-meta">
            <span>{{ t(`codeSigningStage_${entry.request.stage}`) }}</span>
            <span>{{ t("codeSigningCreated") }} {{ d(entry.request.createdAt, "long") }}</span>
            <span v-if="entry.request.completedAt !== null"
              >{{ t("codeSigningCompleted") }}
              {{
                d(entry.request.completedAt, "short") === d(entry.request.createdAt, "short")
                  ? d(entry.request.completedAt, { timeStyle: "short" })
                  : d(entry.request.completedAt, "long")
              }}</span
            >
            <span v-if="availableUntil(entry.request) !== null"
              >{{ t("codeSigningAvailableUntil") }}
              {{ d(availableUntil(entry.request)!, "long") }}</span
            >
          </div>
          <div v-if="entry.failure" class="row-meta signing-failure">
            {{ t("codeSigningFailure") }} · {{ entry.failure.reason
            }}<template v-if="entry.failure.detail"> · {{ entry.failure.detail }}</template>
          </div>
        </div>
        <div v-if="entry.share || supportsDistribution(entry)" class="settings-actions">
          <FluentButton
            v-if="supportsDistribution(entry)"
            type="button"
            size="small"
            :aria-expanded="isOpen(entry.request.id, 'flight')"
            :disabled="loading || locked"
            @click="toggleDetail($event, entry.request.id, 'flight')"
            >{{ t("testFlightOpen") }}</FluentButton
          >
          <template v-if="entry.share">
            <FluentButton
              v-if="supportsDistribution(entry) && availableUntil(entry.request) !== null"
              type="button"
              size="small"
              :aria-expanded="isOpen(entry.request.id, 'distribution')"
              :disabled="loading || locked"
              @click="toggleDetail($event, entry.request.id, 'distribution')"
              >{{ t("iosDistribution") }}</FluentButton
            >
            <a
              v-if="entry.request.stage === 'ios_sign'"
              class="btn btn-sm"
              :href="installUrl(entry.share)"
              >{{ t("codeSigningInstall") }}</a
            >
            <a class="btn btn-sm" :href="fileUrl(entry.share)" download>{{
              t("codeSigningDownload")
            }}</a>
            <FluentButton
              type="button"
              size="small"
              icon-only
              :aria-label="linkLabel(entry.request)"
              :title="linkLabel(entry.request)"
              @click="copyLink(entry.request, entry.share)"
            >
              <AppIcon :name="copied === entry.request.id ? 'check' : 'copy'" :size="14" />
            </FluentButton>
          </template>
        </div>
        <div
          v-if="detail?.id === entry.request.id"
          id="signing-detail"
          class="signing-detail"
          tabindex="-1"
          @keydown.esc="closeDetail"
        >
          <SigningTestFlight
            v-if="detail.kind === 'flight'"
            :request="entry.request"
            @locked="locked = $event"
            @close="closeDetail"
          />
          <SigningDistribution
            v-else-if="entry.share"
            :request="entry.request"
            :file-url="fileUrl(entry.share)"
            @close="closeDetail"
          />
        </div>
      </li>
    </ul>
    <p v-if="truncated" class="row-meta signing-limit">
      {{ t("codeSigningTruncated", { count: entries.length }) }}
    </p>
  </section>
</template>
<style scoped>
.box-header,
.signing-filters {
  flex-wrap: wrap;
}
.box-header h3,
.row-meta {
  margin: 0;
}
.signing-filters {
  display: flex;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-muted);
}
.profile-filter {
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
}
.search-field {
  display: flex;
  flex: 1 1 15rem;
  align-items: center;
  gap: var(--space-2);
  padding: 0 var(--space-2);
  min-width: 0;
  min-height: var(--control-height);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--bg-canvas);
  color: var(--fg-muted);
}
.search-field input {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.signing-filters :deep(.select-field) {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: var(--space-2);
  width: auto;
  max-width: 100%;
  min-width: 0;
}
.signing-filters :deep(.field-label) {
  white-space: nowrap;
}
.signing-version {
  color: var(--fg-muted);
  font-weight: var(--font-weight-regular);
  font-size: var(--font-size-meta);
}
.row-title > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.signing-failure {
  color: var(--danger-fg);
}
.signing-detail {
  flex: 1 1 100%;
  min-width: 0;
  border-radius: var(--radius-md);
}
.signing-limit {
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--border-muted);
}
@media (max-width: 700px) {
  .settings-item-copy {
    flex-basis: 100%;
  }
  .settings-item > .settings-actions {
    gap: var(--space-1);
  }
  .box-header-end {
    margin-inline-start: 0;
  }
}
</style>
