<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type {
  SigningApplicationBundle,
  SigningApplicationEntry,
  SigningApplicationState,
} from "../../../../packages/contracts/src/signing";
import { api, errorMessage, formatBytes } from "../lib/api";
import { useSigningAction } from "../lib/signingAction";
import type { BadgeTone } from "../lib/tasks";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import StatusBadge from "./StatusBadge.vue";

const props = defineProps<{ repositoryId: string }>();
const emit = defineEmits<{ decided: [] }>();
const { t, d } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const applications = ref<SigningApplicationEntry[]>([]);
const loading = ref(true);
const loadError = ref("");
let controller: AbortController | null = null;

const STATE_KEYS: Record<SigningApplicationState, string> = {
  pending: "signingApplicationState_pending",
  approved: "signingApplicationState_approved",
  rejected: "signingApplicationState_rejected",
  superseded: "signingApplicationState_superseded",
};
const STATE_TONES: Record<SigningApplicationState, BadgeTone> = {
  pending: "warning",
  approved: "success",
  rejected: "danger",
  superseded: "neutral",
};
const PROVISION_KEYS = {
  skipped: "signingProvision_skipped",
  succeeded: "signingProvision_succeeded",
  failed: "signingProvision_failed",
};
const PROVISION_TONES: Record<keyof typeof PROVISION_KEYS, BadgeTone> = {
  skipped: "neutral",
  succeeded: "success",
  failed: "danger",
};

const pending = computed(() => applications.value.filter(({ state }) => state === "pending"));
const decided = computed(() => applications.value.filter(({ state }) => state !== "pending"));

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  loadError.value = "";
  try {
    const result = await api.signingApplications(props.repositoryId, current.signal);
    if (!current.signal.aborted) applications.value = result.applications;
  } catch (cause) {
    if (!current.signal.aborted) loadError.value = errorMessage(cause, t);
  } finally {
    if (controller === current) loading.value = false;
  }
}

function decide(entry: SigningApplicationEntry, action: "approve" | "reject" | "provision") {
  return run(`${action}:${entry.id}`, async () => {
    await api.decideSigningApplication(props.repositoryId, entry.id, action);
    await load();
    emit("decided");
  }).then(() => {
    if (actionError.value) return load();
  });
}

function iosBundles(entry: SigningApplicationEntry): SigningApplicationBundle[] {
  const { ios, bundles } = entry.application;
  if (!ios) return [];
  return bundles ?? [{ identifier: ios.bundle_id, name: ios.bundle_id, capabilities: [] }];
}

function isBusy(entry: SigningApplicationEntry, action: string): boolean {
  return busy.value === `${action}:${entry.id}`;
}

onMounted(() => void load());
onUnmounted(() => controller?.abort());
</script>

<template>
  <section
    class="box applications-card"
    :aria-label="t('signingApplicationsTitle')"
    :aria-busy="loading"
  >
    <header class="applications-header">
      <h3>{{ t("signingApplicationsTitle") }}</h3>
      <FluentButton type="button" tone="subtle" size="small" :busy="loading" @click="load">{{
        t("refresh")
      }}</FluentButton>
    </header>
    <NoticeBar v-if="loadError" intent="error">{{ loadError }}</NoticeBar>
    <NoticeBar v-if="actionError" intent="error">{{ actionError }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <p v-if="!loading && !loadError && !applications.length" class="row-meta">
      {{ t("signingApplicationsEmpty") }}
    </p>
    <ul v-if="pending.length" class="application-list">
      <li v-for="entry in pending" :key="entry.id" class="application">
        <div class="application-copy">
          <div class="row-title">
            {{ entry.application.name }}
            <StatusBadge>{{
              t(`runnerSigningPlatform_${entry.application.platform}`)
            }}</StatusBadge>
            <StatusBadge :tone="entry.trust === 'own' ? 'success' : 'brand'">{{
              entry.trust === "own" ? t("signingTrustOwn") : t("signingTrustAuthorized")
            }}</StatusBadge>
          </div>
          <dl class="application-facts">
            <dt>{{ t("signingApplicationSource") }}</dt>
            <dd>{{ entry.source.fullName }}</dd>
            <dt>{{ t("signingApplicationWorkflow") }}</dt>
            <dd>{{ entry.source.workflowPath }}</dd>
            <dt>{{ t("signingApplicationEvents") }}</dt>
            <dd>{{ entry.application.events.join(", ") }}</dd>
            <dt>{{ t("signingApplicationRefs") }}</dt>
            <dd>{{ entry.source.refs.join(", ") }}</dd>
            <dt>{{ t("signingApplicationActors") }}</dt>
            <dd>{{ entry.source.actorIds.join(", ") }}</dd>
            <dt>{{ t("signingApplicationArtifact") }}</dt>
            <dd>
              {{ entry.application.artifactName }}
              <span class="row-meta">{{ formatBytes(entry.application.maxArtifactBytes) }}</span>
            </dd>
            <template v-if="entry.application.releaseTagPattern">
              <dt>{{ t("signingApplicationTagPattern") }}</dt>
              <dd>{{ entry.application.releaseTagPattern }}</dd>
            </template>
            <template v-if="entry.application.ios">
              <dt>{{ t("signingApplicationBundle") }}</dt>
              <dd>
                <div v-for="bundle in iosBundles(entry)" :key="bundle.identifier">
                  {{ bundle.identifier }}
                  <span v-if="bundle.capabilities.length" class="row-meta">{{
                    bundle.capabilities.join(", ")
                  }}</span>
                </div>
              </dd>
            </template>
            <template v-if="entry.application.macos">
              <dt>{{ t("signingApplicationBundle") }}</dt>
              <dd>
                {{ entry.application.macos.bundle_id }}
                <span class="row-meta">
                  {{ entry.application.macos.bundle_name }} ·
                  {{ entry.application.macos.architecture }} ·
                  {{ entry.application.macos.output_format }}</span
                >
              </dd>
            </template>
          </dl>
        </div>
        <div class="settings-actions">
          <FluentButton
            type="button"
            tone="primary"
            :busy="isBusy(entry, 'approve')"
            :disabled="busy !== null"
            @click="decide(entry, 'approve')"
            >{{ t("signingApplicationApprove") }}</FluentButton
          >
          <FluentButton
            type="button"
            :busy="isBusy(entry, 'reject')"
            :disabled="busy !== null"
            @click="decide(entry, 'reject')"
            >{{ t("signingApplicationReject") }}</FluentButton
          >
        </div>
      </li>
    </ul>
    <ul v-if="decided.length" class="application-list application-list-decided">
      <li v-for="entry in decided" :key="entry.id" class="application">
        <div class="application-copy">
          <div class="row-title application-decided-title">
            {{ entry.application.name }}
            <StatusBadge :tone="STATE_TONES[entry.state]">{{
              t(STATE_KEYS[entry.state])
            }}</StatusBadge>
            <StatusBadge v-if="entry.provision" :tone="PROVISION_TONES[entry.provision.state]">{{
              t(PROVISION_KEYS[entry.provision.state])
            }}</StatusBadge>
          </div>
          <div class="row-meta">
            <span>{{ entry.source.fullName }}</span>
            <span v-if="entry.decidedAt !== null">{{ d(entry.decidedAt, "long") }}</span>
            <span v-if="entry.provision?.detail">{{ entry.provision.detail }}</span>
          </div>
        </div>
        <FluentButton
          v-if="entry.state === 'approved' && entry.application.platform === 'ios'"
          type="button"
          size="small"
          :busy="isBusy(entry, 'provision')"
          :disabled="busy !== null"
          @click="decide(entry, 'provision')"
          >{{ t("signingApplicationProvision") }}</FluentButton
        >
      </li>
    </ul>
  </section>
</template>

<style scoped>
.applications-card {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
}
.applications-card h3,
.applications-card p {
  margin: 0;
}
.applications-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.application-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.application {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-top: 1px solid var(--border-muted);
}
.application:first-child {
  border-top: 0;
  padding-top: 0;
}
.application-list + .application-list .application:first-child {
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-muted);
}
.application-copy {
  display: grid;
  flex: 1 1 17rem;
  gap: var(--space-2);
  min-width: 0;
  overflow-wrap: anywhere;
}
.application-decided-title {
  font-size: var(--font-size-body);
}
.application-facts {
  display: grid;
  grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
  gap: var(--space-1) var(--space-3);
  margin: 0;
  font-size: var(--font-size-body);
}
.application-facts dt {
  color: var(--fg-muted);
}
.application-facts dd {
  margin: 0;
}
.application-facts .row-meta {
  display: inline-flex;
  margin-top: 0;
}
</style>
