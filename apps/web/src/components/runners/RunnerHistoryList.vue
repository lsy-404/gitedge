<script setup lang="ts">
import { onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type { RunnerHistoryItem } from "../../../../../packages/contracts/src/runners";
import { api } from "../../lib/api";
import { jobKey, runnerElapsed, runnerWaitMs } from "../../lib/runner-display";
import AppIcon from "../AppIcon.vue";
import StatusBadge from "../StatusBadge.vue";

const props = defineProps<{
  runnerId: string;
  name: string;
  stats: { success: number; failure: number; cancelled: number };
}>();
const { t, d } = useI18n();
const items = ref<RunnerHistoryItem[] | null>(null);
const next = ref<string | null>(null);
const loading = ref(false);
const failed = ref(false);
let controller: AbortController | null = null;
let disposed = false;

function conclusionText(item: RunnerHistoryItem): string {
  if (item.completedAt !== null && item.conclusion === null) return t("runnerAwaitingConclusion");
  return t(
    `runnerConclusion_${item.conclusion ?? (item.startedAt === null ? "queued" : "running")}`
  );
}

async function load(more = false): Promise<void> {
  if (disposed || loading.value || (more && !next.value)) return;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  failed.value = false;
  try {
    const page = await api.runnerHistory(
      props.runnerId,
      more ? (next.value ?? undefined) : undefined,
      current.signal
    );
    if (current.signal.aborted || disposed) return;
    items.value = more ? [...(items.value ?? []), ...page.items] : page.items;
    next.value = page.nextBefore;
  } catch {
    if (!current.signal.aborted && !disposed) failed.value = true;
  } finally {
    if (controller === current) controller = null;
    if (!disposed && !current.signal.aborted) loading.value = false;
  }
}

function toggle(event: Event): void {
  const details = event.currentTarget;
  if (!(details instanceof HTMLDetailsElement)) return;
  if (details.open) void load();
  if (!details.open) {
    controller?.abort();
    items.value = null;
    next.value = null;
    loading.value = false;
  }
}

onUnmounted(() => {
  disposed = true;
  controller?.abort();
});
</script>

<template>
  <details class="runner-history" @toggle="toggle">
    <summary>
      <AppIcon class="history-chevron" name="chevronRight" />
      <strong class="history-name">{{ name }}</strong>
      <span class="history-stats">
        <span class="success"
          ><AppIcon name="checkCircle" />{{ t("runnerConclusion_success") }}
          {{ stats.success }}</span
        >
        <span class="failure"
          ><AppIcon name="alert" />{{ t("runnerConclusion_failure") }} {{ stats.failure }}</span
        >
        <span
          ><AppIcon name="close" />{{ t("runnerConclusion_cancelled") }} {{ stats.cancelled }}</span
        >
      </span>
    </summary>
    <p v-if="failed" class="row-meta">{{ t("runnerHistoryError") }}</p>
    <p v-if="items?.length === 0" class="row-meta">{{ t("runnerHistoryEmpty") }}</p>
    <ul v-if="items?.length" class="settings-list">
      <li v-for="item in items" :key="`${item.kind}:${item.id}`" class="box-row runner-row">
        <div>
          <strong>{{ t(jobKey(item.kind)) }} · {{ item.repository }}</strong>
          <span class="row-meta"
            >{{ item.labels.join(", ") }} ·
            {{ item.startedAt ? d(new Date(item.startedAt), "long") : "—" }}</span
          >
          <span class="row-meta">
            <template v-if="item.previousAttempts">
              {{
                t("runnerCumulativeWait", {
                  time: runnerElapsed(runnerWaitMs(item.claimDelayMs, item.previousAttempts)),
                })
              }}
              ·
              {{
                t("runnerPreviousAttempts", {
                  count: item.previousAttempts.count,
                  time: runnerElapsed(item.previousAttempts.durationMs),
                })
              }}
            </template>
            <template v-else>{{
              t("runnerTimeToClaim", { time: runnerElapsed(item.claimDelayMs) })
            }}</template>
            <template v-if="item.durationMs !== null">
              · {{ t("runnerRunDuration", { time: runnerElapsed(item.durationMs) }) }}</template
            >
          </span>
        </div>
        <StatusBadge
          :tone="
            item.conclusion === 'success'
              ? 'success'
              : item.conclusion === 'failure'
                ? 'danger'
                : 'neutral'
          "
          >{{ conclusionText(item) }}</StatusBadge
        >
      </li>
    </ul>
    <FluentButton v-if="next" type="button" tone="subtle" :busy="loading" @click="load(true)">{{
      t("runnerLoadMore")
    }}</FluentButton>
  </details>
</template>

<style scoped>
.runner-history {
  border-top: 1px solid var(--border-muted);
}
.runner-history:first-of-type {
  border-top: 0;
}
.runner-history summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  cursor: pointer;
  list-style: none;
}
.runner-history summary::-webkit-details-marker {
  display: none;
}
.runner-history summary:hover {
  background: var(--control-bg-hover);
}
.history-chevron {
  color: var(--fg-muted);
  transition: transform var(--duration-fast) var(--ease-standard);
}
.runner-history[open] .history-chevron {
  transform: rotate(90deg);
}
.history-name {
  flex: 1 1 120px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.history-stats {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
  color: var(--fg-muted);
  font-size: var(--font-size-meta);
}
.history-stats span {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}
.history-stats .success {
  color: var(--success-fg);
}
.history-stats .failure {
  color: var(--danger-fg);
}
.runner-history > p,
.runner-history > button {
  margin: var(--space-3) var(--space-4);
}
.runner-row {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-3);
}
.runner-row > div {
  display: grid;
  gap: var(--space-1);
  min-width: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .runner-row {
    flex-direction: column;
  }
}
</style>
