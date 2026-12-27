<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { FluentButton } from "@platform-kit/fluent/vue";
import type {
  ColabAccount,
  RunnerOverview,
  RunnerSettings,
} from "../../../../packages/contracts/src/runners";
import { api, errorMessage } from "../lib/api";
import AccountCodeSigning from "./AccountCodeSigning.vue";
import AppIcon from "./AppIcon.vue";
import NoticeBar from "./NoticeBar.vue";
import StatusState from "./StatusState.vue";
import AccountRunnerServices from "./AccountRunnerServices.vue";
import RunnerActivityTab from "./runners/RunnerActivityTab.vue";
import RunnerConnectionsTab from "./runners/RunnerConnectionsTab.vue";
import RunnerOnDemandTab from "./runners/RunnerOnDemandTab.vue";
import RunnerSlotsTab from "./runners/RunnerSlotsTab.vue";

const tabs = [
  { id: "activity", label: "runnerTab_activity", icon: "activity" },
  { id: "signing", label: "settingsCodeSigning", icon: "shield" },
  { id: "services", label: "runnerTab_services", icon: "settings" },
  { id: "slots", label: "runnerTab_slots", icon: "terminal" },
  { id: "ondemand", label: "runnerTab_ondemand", icon: "cloud" },
  { id: "github", label: "runnerTab_github", icon: "github" },
] as const;
type RunnerTab = (typeof tabs)[number]["id"];

const { t, d } = useI18n();
const route = useRoute();
const router = useRouter();
const tablist = ref<HTMLElement>();
const uploadOpen = ref<boolean>();
const signingHistory = ref<{ refresh: () => Promise<void> } | null>(null);

async function openApkUpload(): Promise<void> {
  uploadOpen.value = true;
  await nextTick();
  (
    document.getElementById("runner-apk-upload") ?? document.getElementById("runner-upload")
  )?.scrollIntoView({ block: "start" });
}

function showSigningHistory(): void {
  uploadOpen.value = false;
  if (activeTab.value === "signing") void signingHistory.value?.refresh();
  else void router.replace({ query: { section: "code-signing" } });
}
const overview = ref<RunnerOverview | null>(null);
const loading = ref(true);
const loadError = ref("");
let overviewController: AbortController | null = null;

const activeTab = computed<RunnerTab>(() =>
  route.query.section === "code-signing"
    ? "signing"
    : (tabs.find((tab) => tab.id === route.query.tab)?.id ?? "activity")
);
const needsOverview = computed(() => !["services", "signing"].includes(activeTab.value));

function selectTab(tab: RunnerTab): void {
  const query = tab === "signing" ? { section: "code-signing" } : { section: "runners", tab };
  void router.replace({ query });
}

function focusTab(index: number): void {
  const next = (index + tabs.length) % tabs.length;
  tablist.value?.querySelector<HTMLButtonElement>(`#runner-tab-${tabs[next].id}`)?.focus();
}

function healthTime(value: number): string {
  return d(new Date(value), "long");
}

async function refresh(): Promise<void> {
  if (!needsOverview.value || document.visibilityState !== "visible") return;
  overviewController?.abort();
  const controller = new AbortController();
  overviewController = controller;
  loading.value = !overview.value;
  loadError.value = "";
  try {
    const next = await api.runnerOverview(controller.signal);
    if (controller.signal.aborted) return;
    overview.value = next;
  } catch (cause) {
    if (!controller.signal.aborted) loadError.value = errorMessage(cause, t);
  } finally {
    if (overviewController === controller) overviewController = null;
    if (!controller.signal.aborted) loading.value = false;
  }
}

function patchOverview(patch: Partial<RunnerOverview>): void {
  if (overview.value) overview.value = { ...overview.value, ...patch };
}

function patchRunner(id: string, patch: Partial<RunnerOverview["runners"][number]>): void {
  if (!overview.value) return;
  patchOverview({
    runners: overview.value.runners.map((runner) =>
      runner.id === id ? { ...runner, ...patch } : runner
    ),
  });
}

function removeRunner(id: string): void {
  // An in-flight poll may still return the removed runner.
  overviewController?.abort();
  if (overview.value)
    patchOverview({ runners: overview.value.runners.filter((runner) => runner.id !== id) });
}

function applySettings(settings: RunnerSettings): void {
  if (!overview.value) return;
  patchOverview({
    slotPriority: settings.slotPriority,
    onDemandPriority: settings.onDemandPriority,
    githubIncludedUsd: settings.githubIncludedUsd,
    colab: { ...overview.value.colab, enabled: settings.colabEnabled },
  });
}

function applyAccount(account: ColabAccount | null): void {
  if (overview.value) patchOverview({ colab: { ...overview.value.colab, account } });
}

watch(
  needsOverview,
  (enabled, _, onCleanup) => {
    if (!enabled) return;
    void refresh();
    const timer = setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    onCleanup(() => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      overviewController?.abort();
    });
  },
  { immediate: true }
);
</script>

<template>
  <section class="settings-panel runner-dashboard">
    <header class="runner-header">
      <h2>{{ t("runnerDashboardTitle") }}</h2>
      <div class="settings-actions">
        <FluentButton
          v-if="needsOverview"
          type="button"
          tone="subtle"
          :busy="loading"
          @click="refresh"
        >
          {{ t("refresh") }}
        </FluentButton>
        <FluentButton
          type="button"
          :tone="uploadOpen ? 'subtle' : 'primary'"
          :aria-expanded="!!uploadOpen"
          :aria-controls="uploadOpen ? 'runner-upload' : undefined"
          @click="uploadOpen = !uploadOpen"
        >
          <AppIcon :name="uploadOpen ? 'close' : 'upload'" />
          {{ uploadOpen ? t("close") : t("signingUploadTitle") }}
        </FluentButton>
      </div>
    </header>
    <div
      ref="tablist"
      class="tab-list runner-tabs"
      role="tablist"
      :aria-label="t('runnerTabsLabel')"
    >
      <button
        v-for="(tab, index) in tabs"
        :id="`runner-tab-${tab.id}`"
        :key="tab.id"
        class="tab"
        type="button"
        role="tab"
        aria-controls="runner-panel"
        :aria-selected="activeTab === tab.id"
        :tabindex="activeTab === tab.id ? 0 : -1"
        @click="selectTab(tab.id)"
        @keydown.left.prevent="focusTab(index - 1)"
        @keydown.right.prevent="focusTab(index + 1)"
        @keydown.home.prevent="focusTab(0)"
        @keydown.end.prevent="focusTab(tabs.length - 1)"
      >
        <AppIcon :name="tab.icon" />
        {{ t(tab.label) }}
      </button>
    </div>
    <div
      id="runner-panel"
      class="runner-panel"
      role="tabpanel"
      :aria-labelledby="`runner-tab-${activeTab}`"
    >
      <AccountRunnerServices
        id="runner-upload"
        v-if="activeTab === 'services' || uploadOpen !== undefined"
        v-show="activeTab === 'services' || uploadOpen"
        :manage="activeTab === 'services'"
        :upload="!!uploadOpen"
        @history="showSigningHistory"
      />
      <AccountCodeSigning
        v-if="activeTab === 'signing'"
        ref="signingHistory"
        @upload="openApkUpload"
      />
      <template v-else-if="needsOverview">
        <NoticeBar v-if="loadError && overview" intent="error">{{ loadError }}</NoticeBar>
        <div v-if="!overview" class="box">
          <StatusState :loading="loading" :error="loadError" @retry="refresh" />
        </div>
        <template v-else>
          <NoticeBar v-if="overview.truncated" intent="warning">{{
            t("runnerTruncated")
          }}</NoticeBar>
          <RunnerActivityTab v-if="activeTab === 'activity'" :overview="overview" />
          <RunnerSlotsTab
            v-else-if="activeTab === 'slots'"
            :overview="overview"
            @labels="(id, labels) => patchRunner(id, { labels })"
            @type="(id, type) => patchRunner(id, { type })"
            @removed="removeRunner"
            @settings="applySettings"
          />
          <RunnerOnDemandTab
            v-else-if="activeTab === 'ondemand'"
            :overview="overview"
            @quota="(githubQuota) => patchOverview({ githubQuota })"
            @account="applyAccount"
            @settings="applySettings"
          />
          <RunnerConnectionsTab v-else :connections="overview.github" />
          <p v-if="activeTab === 'activity' || activeTab === 'slots'" class="row-meta">
            {{ t("runnerHealthSource") }} ·
            {{
              overview.healthSource.availability === "available"
                ? t("runnerHealthSource_available")
                : t("runnerHealthSource_unavailable")
            }}
            · {{ healthTime(overview.healthSource.checkedAt) }}
          </p>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.runner-dashboard,
.runner-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-4);
  min-width: 0;
}
.runner-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.runner-header h2 {
  margin: 0;
}
.runner-tabs {
  min-width: 0;
}
@media (max-width: 1100px) {
  .runner-tabs > .tab {
    padding-inline: var(--space-2);
  }
  .runner-tabs .icon {
    display: none;
  }
}
@media (max-width: 660px), (min-width: 761px) and (max-width: 960px) {
  .runner-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    row-gap: 0;
  }
  .runner-tabs > .tab {
    justify-content: center;
    padding-inline: var(--space-1);
    line-height: var(--line-height-body);
    white-space: normal;
  }
}
@media (max-width: 380px) {
  .runner-tabs:lang(en) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
