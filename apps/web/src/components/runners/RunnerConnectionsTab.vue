<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { runnerElapsed } from "../../lib/runner-display";
import StatusBadge from "../StatusBadge.vue";
import type { RunnerOverviewGithubConnection } from "../../../../../packages/contracts/src/runners";

defineProps<{ connections: RunnerOverviewGithubConnection[] }>();
const { t, d } = useI18n();
</script>

<template>
  <section class="box runner-section">
    <h3>{{ t("runnerConnection") }}</h3>
    <p v-if="connections.length === 0" class="empty-state">{{ t("runnerNoConnections") }}</p>
    <ul class="settings-list">
      <li
        v-for="connection in connections"
        :key="connection.connectionId"
        class="box-row settings-item"
      >
        <div class="settings-item-copy">
          <div class="row-title">
            <RouterLink
              :to="{
                path: '/' + connection.repository + '/settings',
                query: { section: 'githubSync' },
              }"
              >{{ connection.repository }}</RouterLink
            >
            · {{ connection.remote }}
            <StatusBadge :tone="connection.enabled ? 'success' : 'warning'">{{
              t(connection.enabled ? "settingsActive" : "runnerConnectionDisabled")
            }}</StatusBadge>
          </div>
          <div v-if="!connection.enabled" class="row-meta">
            {{ t("runnerConnectionPaused") }}
          </div>
          <div class="row-meta">
            <template v-if="connection.errorCode"
              >{{ t("runnerSyncErrorCode", { code: connection.errorCode }) }} ·
            </template>
            {{ t("runnerFailureCount", { count: connection.failureCount }) }} ·
            {{ t("runnerQueue") }} · {{ connection.queued }}
            <template v-if="connection.oldestQueuedAt != null">
              · {{ t("runnerOldestQueue") }}
              {{ runnerElapsed(Date.now() - connection.oldestQueuedAt) }}
            </template>
            · {{ t("runnerPendingCleanup", { count: connection.pendingCleanup }) }}
          </div>
          <div class="row-meta">
            {{ t("runnerLastSynced") }}:
            {{ connection.lastSyncedAt ? d(new Date(connection.lastSyncedAt), "long") : "—" }}
            · {{ t("runnerLastJob") }}:
            {{ connection.lastJobAt ? d(new Date(connection.lastJobAt), "long") : "—" }}
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.runner-section {
  padding: var(--space-4);
}
.runner-section h3 {
  margin: 0 0 var(--space-2);
  font-size: 1rem;
}
.empty-state {
  color: var(--fg-muted);
}
</style>
