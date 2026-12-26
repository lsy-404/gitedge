<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type { SigningTrustedSources } from "../../../../packages/contracts/src/signing";
import { api, errorMessage } from "../lib/api";
import { useSigningAction } from "../lib/signingAction";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import TextField from "./TextField.vue";

const props = defineProps<{ repositoryId: string }>();
const { t, d } = useI18n();
const { reauth, busy, error: actionError, run } = useSigningAction(t);
const sources = ref<SigningTrustedSources | null>(null);
const fullName = ref("");
const loadError = ref("");
let controller: AbortController | null = null;

async function load(): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loadError.value = "";
  try {
    const result = await api.signingTrustedSources(props.repositoryId, current.signal);
    if (!current.signal.aborted) sources.value = result;
  } catch (cause) {
    if (!current.signal.aborted) loadError.value = errorMessage(cause, t);
  }
}

function add(): Promise<void> {
  const name = fullName.value.trim();
  if (!name) return Promise.resolve();
  return run("add", async () => {
    sources.value = await api.addSigningTrustedSource(props.repositoryId, name);
    fullName.value = "";
  });
}

function remove(githubRepositoryId: string): Promise<void> {
  return run(githubRepositoryId, async () => {
    sources.value = await api.removeSigningTrustedSource(props.repositoryId, githubRepositoryId);
  });
}

onMounted(() => void load());
onUnmounted(() => controller?.abort());
</script>

<template>
  <section
    class="box trusted-card"
    :aria-label="t('signingTrustedTitle')"
    :aria-busy="!sources && !loadError"
  >
    <h3>{{ t("signingTrustedTitle") }}</h3>
    <NoticeBar v-if="loadError" intent="error">{{ loadError }}</NoticeBar>
    <NoticeBar v-if="actionError" intent="error">{{ actionError }}</NoticeBar>
    <ReauthPrompt v-if="reauth.pending.value" @confirmed="reauth.confirmed" />
    <template v-if="sources">
      <p v-if="sources.own">
        {{
          t("signingTrustedOwn", {
            login: sources.own.login ? `@${sources.own.login}` : sources.own.githubUserId,
          })
        }}
      </p>
      <p v-else class="row-meta">{{ t("signingTrustedOwnMissing") }}</p>
      <ul v-if="sources.repositories.length" class="trusted-list">
        <li v-for="repository in sources.repositories" :key="repository.githubRepositoryId">
          <div>
            <strong>{{ repository.fullName }}</strong>
            <span class="row-meta">{{ d(repository.addedAt, "long") }}</span>
          </div>
          <FluentButton
            type="button"
            tone="danger"
            size="small"
            :aria-label="t('signingTrustedRemoveNamed', { name: repository.fullName })"
            :busy="busy === repository.githubRepositoryId"
            :disabled="busy !== null"
            @click="remove(repository.githubRepositoryId)"
            >{{ t("signingTrustedRemove") }}</FluentButton
          >
        </li>
      </ul>
      <form class="trusted-form" @submit.prevent="add">
        <TextField
          v-model="fullName"
          autocomplete="off"
          spellcheck="false"
          maxlength="200"
          pattern="[\w.\-]+/[\w.\-]+"
          :placeholder="t('signingTrustedPlaceholder')"
          :disabled="busy !== null"
          >{{ t("signingTrustedAdd") }}</TextField
        >
        <FluentButton
          type="submit"
          :busy="busy === 'add'"
          :disabled="busy !== null || !fullName.trim()"
          >{{ t("signingTrustedAuthorize") }}</FluentButton
        >
      </form>
    </template>
  </section>
</template>

<style scoped>
.trusted-card {
  display: grid;
  gap: var(--space-3);
  padding: var(--space-4);
}
.trusted-card h3,
.trusted-card p {
  margin: 0;
}
.trusted-list {
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
}
.trusted-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-top: 1px solid var(--border-muted);
}
.trusted-list li:first-child {
  border-top: 0;
}
.trusted-list li > div {
  min-width: 0;
  overflow-wrap: anywhere;
}
.trusted-list .row-meta {
  display: inline-flex;
  margin: 0 0 0 var(--space-3);
}
.trusted-form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
  max-width: 38rem;
}
.trusted-form :deep(.text-field) {
  flex: 1 1 14rem;
  min-width: 0;
  width: auto;
}
</style>
