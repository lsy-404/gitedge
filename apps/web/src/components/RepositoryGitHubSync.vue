<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton, FluentCheckbox, FluentField } from "@platform-kit/fluent/vue";
import type {
  GitHubSyncCheck,
  GitHubSyncJob,
  GitHubSyncState,
} from "../../../../packages/contracts/src/github-sync";
import { api, ApiError, errorMessage } from "../lib/api";
import { useReauthRetry } from "../lib/reauth";
import ConfirmButton from "./ConfirmButton.vue";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import StatusBadge from "./StatusBadge.vue";
import StatusState from "./StatusState.vue";

const props = defineProps<{ repositoryId: string; canManage: boolean }>();
const { t, d } = useI18n();
const reauth = useReauthRetry();
const state = ref<GitHubSyncState | null>(null);
const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const notice = ref("");
const busy = ref(false);
const checking = ref(false);
const checkResult = ref<GitHubSyncCheck | null>(null);
const checkError = ref("");
const owner = ref("");
const repository = ref("");
const allowVisibilityMismatch = ref(false);
let version = 0;
let checkVersion = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let requestInFlight = false;

const connection = computed(() => state.value?.connection ?? null);
const expandJobs = ref(false);
const latestJobs = computed(() => state.value?.jobs.slice(0, expandJobs.value ? 50 : 10) ?? []);
const checkStatusKeys: Record<GitHubSyncCheck["status"], string> = {
  missing: "githubSyncCheckStatus_missing",
  unchanged: "githubSyncCheckStatus_unchanged",
  inbound: "githubSyncCheckStatus_inbound",
  outbound: "githubSyncCheckStatus_outbound",
  conflict: "githubSyncCheckStatus_conflict",
};
type RefDifference = GitHubSyncCheck["differences"][number];

function mayDelete(item: RefDifference): boolean {
  return (
    (item.status === "inbound" && item.githubOid === null) ||
    (item.status === "outbound" && item.localOid === null)
  );
}

function comparisonAction(item: RefDifference) {
  if (mayDelete(item)) return "githubSyncCheckDelete";
  return item.localOid && item.githubOid ? "githubSyncCheckUpdate" : "githubSyncCheckCreate";
}

const previewGroups = computed(() => {
  const differences = checkResult.value?.differences ?? [];
  const groups = [
    { status: "conflict", label: "githubSyncCheckStatus_conflict" },
    { status: "inbound", label: "githubSyncDirectionInbound" },
    { status: "outbound", label: "githubSyncDirectionOutbound" },
  ] as const;
  return groups
    .map((group) => ({
      ...group,
      rows: differences
        .filter((row) => row.status === group.status)
        .sort((a, b) => Number(mayDelete(b)) - Number(mayDelete(a))),
    }))
    .filter((group) => group.rows.length);
});
const possibleDeletes = computed(
  () => checkResult.value?.differences.filter(mayDelete).length ?? 0
);
const jobStatusKeys: Record<GitHubSyncJob["status"], string> = {
  pending: "githubSyncStatus_pending",
  running: "githubSyncStatus_running",
  success: "githubSyncStatus_success",
  conflict: "githubSyncStatus_conflict",
  failed: "githubSyncStatus_failed",
  ignored: "githubSyncStatus_ignored",
};
const canConfigure = computed(
  () => props.canManage && owner.value.trim() !== "" && repository.value.trim() !== ""
);

function resetCheck(): void {
  checkVersion += 1;
  checking.value = false;
  checkResult.value = null;
  checkError.value = "";
}

async function load(): Promise<void> {
  const currentVersion = version;
  requestInFlight = true;
  loadError.value = "";
  try {
    const result = await api.githubSyncState(props.repositoryId);
    if (currentVersion === version) {
      if (state.value?.connection?.id !== result.connection?.id) resetCheck();
      state.value = result;
      owner.value ||= result.connection?.owner ?? "";
      repository.value ||= result.connection?.repository ?? "";
    }
  } catch {
    if (currentVersion === version) loadError.value = t("githubSyncLoadError");
  } finally {
    if (currentVersion === version) {
      requestInFlight = false;
      loading.value = false;
    }
  }
}

function scheduleRefresh(): void {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (connection.value?.enabled && !document.hidden && !requestInFlight && !busy.value)
      void load();
  }, 5000);
}

async function save(): Promise<void> {
  if (!canConfigure.value || busy.value) return;
  const currentVersion = version;
  resetCheck();
  busy.value = true;
  actionError.value = "";
  notice.value = "";
  try {
    const result = await api.saveGitHubSync(props.repositoryId, {
      owner: owner.value.trim(),
      repository: repository.value.trim(),
      allowVisibilityMismatch: allowVisibilityMismatch.value,
    });
    if (currentVersion !== version) return;
    state.value = result;
    owner.value = result.connection?.owner ?? owner.value.trim();
    repository.value = result.connection?.repository ?? repository.value.trim();
    notice.value = t("githubSyncSaved");
  } catch (cause) {
    if (currentVersion !== version) return;
    if (reauth.intercept(cause, save)) return;
    actionError.value =
      cause instanceof ApiError && cause.code === "github_token_missing"
        ? t("githubSyncTokenMissing")
        : errorMessage(cause, t, {}, "githubSyncActionError");
  } finally {
    if (currentVersion === version) busy.value = false;
  }
}

async function updateState(action: () => Promise<GitHubSyncState>): Promise<void> {
  if (busy.value) return;
  const currentVersion = version;
  resetCheck();
  busy.value = true;
  actionError.value = "";
  notice.value = "";
  try {
    const result = await action();
    if (currentVersion !== version) return;
    state.value = result;
    if (!result.connection) notice.value = t("githubSyncDisconnected");
  } catch (cause) {
    if (currentVersion !== version) return;
    if (reauth.intercept(cause, () => updateState(action))) return;
    actionError.value = errorMessage(cause, t, {}, "githubSyncActionError");
  } finally {
    if (currentVersion === version) busy.value = false;
  }
}

function retry(job: GitHubSyncJob): void {
  if (!connection.value?.enabled) return;
  void updateState(() => api.retryGitHubSyncJob(props.repositoryId, job.id));
}

async function checkRefs(): Promise<void> {
  if (!props.canManage || !connection.value || checking.value) return;
  const currentVersion = version;
  const currentCheck = ++checkVersion;
  checking.value = true;
  checkError.value = "";
  checkResult.value = null;
  try {
    const result = await api.checkGitHubSync(props.repositoryId);
    if (currentVersion === version && currentCheck === checkVersion) checkResult.value = result;
  } catch (cause) {
    if (currentVersion !== version || currentCheck !== checkVersion) return;
    const keys: Record<string, string> = {
      github_token_missing: "githubSyncTokenMissing",
      github_http_401: "githubSyncCheckUnauthorized",
      sync_ref_limit: "githubSyncCheckLimit",
      github_ref_unavailable: "githubSyncCheckRefUnavailable",
      github_repository_policy_changed: "githubSyncCheckPolicyChanged",
      github_check_failed: "githubSyncCheckFailed",
    };
    const key = cause instanceof ApiError && cause.code ? keys[cause.code] : undefined;
    checkError.value = key ? t(key) : errorMessage(cause, t, {}, "githubSyncCheckFailed");
  } finally {
    if (currentVersion === version && currentCheck === checkVersion) checking.value = false;
  }
}

function toggleEnabled(): void {
  const current = connection.value;
  if (current)
    void updateState(() => api.setGitHubSyncEnabled(props.repositoryId, !current.enabled));
}

function toggleRunner(): void {
  const current = connection.value;
  if (current)
    void updateState(() => api.setGitHubRunnerEnabled(props.repositoryId, !current.runnerEnabled));
}

function statusTone(job: GitHubSyncJob): "success" | "warning" | "danger" | "neutral" {
  if (job.status === "success") return "success";
  if (job.status === "conflict") return "warning";
  if (job.status === "failed") return "danger";
  return "neutral";
}

watch(
  () => [props.repositoryId, props.canManage] as const,
  ([, canManage]) => {
    version += 1;
    resetCheck();
    expandJobs.value = false;
    state.value = null;
    loadError.value = "";
    actionError.value = "";
    notice.value = "";
    reauth.pending.value = null;
    busy.value = false;
    requestInFlight = false;
    owner.value = "";
    repository.value = "";
    loading.value = canManage;
    if (canManage) void load();
    else loading.value = false;
  },
  { immediate: true }
);
scheduleRefresh();

onBeforeUnmount(() => {
  version += 1;
  if (timer) clearInterval(timer);
});
</script>

<template>
  <section class="box github-sync" aria-labelledby="github-sync-title">
    <header class="box-header">
      <h3 id="github-sync-title">{{ t("githubSyncTitle") }}</h3>
      <FluentButton type="button" :disabled="loading || busy" @click="load">{{
        t("githubSyncRefresh")
      }}</FluentButton>
    </header>
    <p class="box-row field-hint">{{ t("githubSyncIntro") }}</p>
    <NoticeBar v-if="!canManage" intent="info">{{ t("settingsOwnerOnly") }}</NoticeBar>
    <StatusState
      v-else-if="loading || loadError"
      :loading="loading"
      :error="loadError"
      @retry="load"
    />
    <template v-else>
      <div v-if="connection" class="github-sync-connection box-row">
        <NoticeBar v-if="connection.errorCode" intent="error"
          >{{ t("githubSyncConnectionError") }} ({{ connection.errorCode }})</NoticeBar
        >
        <div class="github-sync-summary">
          <div class="row-title">
            <a :href="connection.githubUrl" target="_blank" rel="noreferrer">
              {{ connection.owner }}/{{ connection.repository }}
            </a>
            <StatusBadge :tone="connection.enabled ? 'success' : 'neutral'">{{
              t(connection.enabled ? "githubSyncEnabled" : "githubSyncDisabled")
            }}</StatusBadge>
            <StatusBadge :tone="connection.webhookReady ? 'success' : 'warning'">{{
              t(connection.webhookReady ? "githubSyncWebhookReady" : "githubSyncWebhookPending")
            }}</StatusBadge>
          </div>
          <small>
            {{ t("githubSyncLastSuccess") }}:
            {{
              connection.lastSyncedAt === null
                ? t("githubSyncNever")
                : d(connection.lastSyncedAt, "long")
            }}
          </small>
          <div class="github-sync-counts">
            <span>{{ t("githubSyncPendingCount") }} · {{ connection.pending }}</span>
            <span v-if="connection.pending">{{
              t("githubSyncPendingDirections", {
                inbound: connection.pending - connection.pendingOutbound,
                outbound: connection.pendingOutbound,
              })
            }}</span>
            <span>{{ t("githubSyncConflictCount") }}: {{ connection.conflicts }}</span>
            <span>{{ t("githubSyncFailedCount") }}: {{ connection.failed }}</span>
          </div>
        </div>
        <FluentCheckbox
          :model-value="connection.runnerEnabled"
          :disabled="busy || !connection.enabled"
          @update:model-value="toggleRunner"
        >
          {{ t("githubSyncRunnerEnabled") }}
        </FluentCheckbox>
        <NoticeBar v-if="connection.runnerEnabled && !connection.enabled" intent="warning">
          {{ t("githubSyncRunnerPaused") }}
        </NoticeBar>
        <p class="field-hint">{{ t("githubSyncRunnerHint") }}</p>
        <div class="settings-actions">
          <FluentButton type="button" :disabled="busy" @click="toggleEnabled">{{
            t(connection.enabled ? "githubSyncPause" : "githubSyncResume")
          }}</FluentButton>
          <FluentButton
            type="button"
            :disabled="busy || !connection.enabled"
            :busy="busy"
            @click="
              connection.enabled && updateState(() => api.reconcileGitHubSync(props.repositoryId))
            "
            >{{ t("githubSyncReconcile") }}</FluentButton
          >
          <ConfirmButton
            tone="secondary"
            :label="t('githubSyncDisconnect')"
            :prompt="t('githubSyncDisconnectConfirm')"
            :disabled="busy"
            @confirm="updateState(() => api.disconnectGitHubSync(props.repositoryId))"
          />
        </div>
      </div>

      <section v-if="connection" class="box-row github-sync-summary">
        <strong>{{ t("githubSyncCheckTitle") }}</strong>
        <p class="field-hint">{{ t("githubSyncCheckHint") }}</p>
        <FluentButton
          type="button"
          :disabled="checking || busy"
          :busy="checking"
          @click="checkRefs"
        >
          {{ t("githubSyncCheckButton") }}
        </FluentButton>
        <NoticeBar v-if="checkError" intent="error">{{ checkError }}</NoticeBar>
        <template v-if="checkResult">
          <strong>{{ t(checkStatusKeys[checkResult.status]) }}</strong>
          <span
            >{{ t("githubSyncCheckBranch") }} <code>{{ checkResult.branch }}</code></span
          >
          <span
            >GitEdge
            <code :title="checkResult.localOid ?? undefined">{{
              checkResult.localOid?.slice(0, 7) ?? t("githubSyncCheckAbsent")
            }}</code></span
          >
          <span
            >GitHub
            <code :title="checkResult.githubOid ?? undefined">{{
              checkResult.githubOid?.slice(0, 7) ?? t("githubSyncCheckAbsent")
            }}</code></span
          >
          <div class="github-sync-counts">
            <span>{{ t("githubSyncCheckMatched", { count: checkResult.matched }) }}</span>
            <span>{{
              t("githubSyncCheckChanged", { count: checkResult.differences.length })
            }}</span>
          </div>
          <NoticeBar v-if="possibleDeletes" intent="warning">
            {{ t("githubSyncCheckDeletes", { count: possibleDeletes }) }}
          </NoticeBar>
          <p v-if="previewGroups.length" class="field-hint">{{ t("githubSyncCheckScope") }}</p>
          <details
            v-for="group in previewGroups"
            :key="group.status"
            class="github-sync-preview"
            :open="group.status === 'conflict' && group.rows.length <= 5"
          >
            <summary>{{ t(group.label) }} · {{ group.rows.length }}</summary>
            <ul class="settings-list">
              <li v-for="item in group.rows" :key="item.ref" class="box-row github-sync-summary">
                <div class="row-title">
                  <StatusBadge
                    v-if="group.status !== 'conflict'"
                    :tone="mayDelete(item) ? 'danger' : 'neutral'"
                    >{{ t(comparisonAction(item)) }}</StatusBadge
                  >
                  <code>{{ item.ref }}</code>
                </div>
                <small class="github-sync-counts">
                  <span
                    >GitEdge
                    <code :title="item.localOid ?? undefined">{{
                      item.localOid?.slice(0, 7) ?? t("githubSyncCheckAbsent")
                    }}</code></span
                  >
                  <span
                    >GitHub
                    <code :title="item.githubOid ?? undefined">{{
                      item.githubOid?.slice(0, 7) ?? t("githubSyncCheckAbsent")
                    }}</code></span
                  >
                  <span
                    >{{ t("githubSyncCheckBaseline") }}
                    <code :title="item.lastSyncedOid ?? undefined">{{
                      item.lastSyncedOid === "0".repeat(40)
                        ? t("githubSyncCheckPreviouslyDeleted")
                        : (item.lastSyncedOid?.slice(0, 7) ?? t("githubSyncCheckNoBaseline"))
                    }}</code></span
                  >
                </small>
              </li>
            </ul>
          </details>
          <small>{{ t("githubSyncCheckedAt") }} {{ d(checkResult.checkedAt, "long") }}</small>
        </template>
      </section>

      <section v-if="connection" class="github-sync-jobs" :aria-label="t('githubSyncJobs')">
        <header class="box-header">
          <h4>{{ t("githubSyncJobs") }}</h4>
          <FluentButton
            v-if="state && state.jobs.length > 10"
            size="small"
            type="button"
            :aria-expanded="expandJobs"
            @click="expandJobs = !expandJobs"
          >
            {{
              expandJobs
                ? t("githubSyncCollapse")
                : t("githubSyncExpand", { count: state.jobs.length })
            }}
          </FluentButton>
        </header>
        <p v-if="expandJobs && state?.jobsTruncated" class="box-row field-hint">
          {{ t("githubSyncJobsTruncated") }}
        </p>
        <p v-if="!latestJobs.length" class="box-row muted">{{ t("githubSyncNoJobs") }}</p>
        <ul v-else class="settings-list">
          <li v-for="job in latestJobs" :key="job.id" class="box-row github-sync-job">
            <div class="github-sync-summary">
              <div class="row-title">
                <StatusBadge :tone="statusTone(job)">{{
                  t(jobStatusKeys[job.status])
                }}</StatusBadge>
                {{ job.event }} ·
                {{
                  t(
                    job.direction === "inbound"
                      ? "githubSyncDirectionInbound"
                      : "githubSyncDirectionOutbound"
                  )
                }}
              </div>
              <small>
                <template v-if="job.ref">{{ job.ref }} · </template>
                {{ d(job.createdAt, "long") }} ·
                {{ t("githubSyncAttempts", { count: job.attempts }) }}
                <template v-if="job.errorCode"> · {{ job.errorCode }}</template>
              </small>
            </div>
            <FluentButton
              v-if="job.status === 'conflict' || job.status === 'failed'"
              size="small"
              type="button"
              :disabled="busy || !connection.enabled"
              @click="retry(job)"
              >{{ t("githubSyncRetry") }}</FluentButton
            >
          </li>
        </ul>
      </section>

      <div class="github-sync-config box-row">
        <div class="row-copy">
          <strong>{{ connection ? t("githubSyncUpdate") : t("githubSyncConnect") }}</strong>
          <p>{{ t("githubSyncTokenHint") }}</p>
        </div>
        <div class="github-sync-fields">
          <FluentField v-model="owner" :label="t('githubSyncOwner')" :disabled="busy" />
          <FluentField v-model="repository" :label="t('githubSyncRepository')" :disabled="busy" />
          <FluentCheckbox
            v-model="allowVisibilityMismatch"
            :label="t('githubSyncVisibilityMismatch')"
            :disabled="busy"
          />
          <p class="field-hint">{{ t("githubSyncVisibilityHint") }}</p>
          <FluentButton type="button" :disabled="!canConfigure || busy" :busy="busy" @click="save">
            {{ connection ? t("githubSyncUpdate") : t("githubSyncConnect") }}
          </FluentButton>
        </div>
      </div>
      <NoticeBar v-if="actionError" intent="error">{{ actionError }}</NoticeBar>
      <NoticeBar v-else-if="notice" intent="success">{{ notice }}</NoticeBar>
    </template>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
  </section>
</template>

<style scoped>
.github-sync-summary,
.github-sync-fields {
  display: grid;
  gap: var(--space-2);
}

.github-sync-connection,
.github-sync-job {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.github-sync-counts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
}

.github-sync-preview summary {
  cursor: pointer;
  padding-block: var(--space-2);
  font-weight: 600;
}

.github-sync-preview .settings-list {
  max-block-size: 22rem;
  overflow: auto;
}

.github-sync-preview code {
  white-space: normal;
  overflow-wrap: anywhere;
}

.github-sync-config {
  display: grid;
  grid-template-columns: minmax(12rem, 1fr) minmax(18rem, 2fr);
  gap: var(--space-4);
}

.github-sync-jobs .box-header {
  padding-inline: var(--space-4);
}

@media (max-width: 48rem) {
  .github-sync-connection,
  .github-sync-job {
    align-items: flex-start;
    flex-direction: column;
  }

  .github-sync-config {
    grid-template-columns: 1fr;
  }
}
</style>
