<script setup lang="ts">
import { computed, onMounted, ref, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import type {
  SigningTesterAction,
  SigningTesters,
} from "../../../../packages/contracts/src/signing";
import { api, ApiError } from "../lib/api";
import { testFlightError } from "../lib/testFlightErrors";
import { useReauthRetry } from "../lib/reauth";
import NoticeBar from "./NoticeBar.vue";
import ReauthPrompt from "./ReauthPrompt.vue";
import SelectField from "./SelectField.vue";
import StatusState from "./StatusState.vue";
import TextField from "./TextField.vue";

const props = defineProps<{ repositoryId: string; profile: string }>();
const emit = defineEmits<{ locked: [value: boolean] }>();
const { t, d } = useI18n();
const reauth = useReauthRetry();
const data = ref<SigningTesters | null>(null);
const busy = ref(false);
const locked = computed(() => busy.value || !!reauth.pending.value);
const error = ref("");
const success = ref("");
const email = ref("");
const code = ref("");
const copied = ref(false);
watchEffect(() => emit("locked", locked.value || !!code.value));

async function load(groupId?: string): Promise<void> {
  if (locked.value) return;
  busy.value = true;
  error.value = "";
  success.value = "";
  if (groupId !== data.value?.groupId) {
    data.value = null;
    email.value = "";
  }
  try {
    data.value = await api.signingTesters(props.repositoryId, props.profile, groupId);
  } catch (cause) {
    if (reauth.intercept(cause, () => load(groupId))) return;
    error.value = testFlightError(cause, t);
  } finally {
    busy.value = false;
  }
}

async function act(action: SigningTesterAction): Promise<void> {
  if (locked.value) return;
  busy.value = true;
  error.value = "";
  success.value = "";
  try {
    const result = await api.signingTesterAction(props.repositoryId, props.profile, action);
    if (action.action === "create-code" && result.code) {
      code.value = result.code;
      copied.value = false;
    }
    if (action.action === "invite") email.value = "";
    success.value = t("testFlightActionDone");
    try {
      data.value = await api.signingTesters(props.repositoryId, props.profile, action.groupId);
    } catch (cause) {
      error.value = t("testFlightRefreshFailed") + " " + testFlightError(cause, t);
    }
  } catch (cause) {
    if (reauth.intercept(cause, () => act(action))) return;
    if (cause instanceof ApiError && cause.code === "testflight_pending") {
      data.value = await api
        .signingTesters(props.repositoryId, props.profile, action.groupId)
        .catch(() => null);
    }
    error.value = testFlightError(cause, t);
  } finally {
    busy.value = false;
  }
}
const stateKeys: Record<string, string> = {
  NOT_INVITED: "testFlightTesterState_NOT_INVITED",
  INVITED: "testFlightTesterState_INVITED",
  ACCEPTED: "testFlightTesterState_ACCEPTED",
  INSTALLED: "testFlightTesterState_INSTALLED",
  REVOKED: "testFlightTesterState_REVOKED",
};
function testerState(state: string): string {
  return Object.hasOwn(stateKeys, state) ? t(stateKeys[state]) : state;
}
function base() {
  return data.value?.groupId ? { appId: data.value.appId, groupId: data.value.groupId } : null;
}
function invite(): void {
  const b = base();
  if (b && email.value.trim()) void act({ ...b, action: "invite", email: email.value.trim() });
}
function testerAction(action: "resend" | "remove", testerId: string): void {
  const b = base();
  if (
    !b ||
    !window.confirm(t(action === "remove" ? "testFlightRemoveConfirm" : "testFlightResendConfirm"))
  )
    return;
  void act({ ...b, action, testerId });
}
function createCode(): void {
  const b = base();
  if (b) void act({ ...b, action: "create-code" });
}
function revoke(codeId: string): void {
  const b = base();
  if (b) void act({ ...b, action: "revoke-code", codeId });
}
async function copy(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copied.value = true;
  } catch {
    error.value = t("copyFailed");
  }
}
onMounted(() => void load());
</script>

<template>
  <section class="testers" :aria-label="t('testFlightManageTesters')">
    <NoticeBar v-if="error" intent="error">{{ error }}</NoticeBar>
    <NoticeBar v-if="success" intent="success">{{ success }}</NoticeBar>
    <template v-if="reauth.pending.value">
      <ReauthPrompt @confirmed="reauth.confirmed" />
      <FluentButton type="button" @click="reauth.pending.value = null">{{
        t("cancel")
      }}</FluentButton>
    </template>
    <StatusState v-if="!data && !error" loading />
    <FluentButton v-if="!data && error" type="button" :disabled="locked" @click="load()">{{
      t("refresh")
    }}</FluentButton>
    <template v-if="data">
      <div class="tester-row tester-heading">
        <strong>{{ data.bundleId }}</strong>
        <FluentButton
          size="small"
          type="button"
          tone="subtle"
          :disabled="locked"
          @click="load(data.groupId ?? undefined)"
        >
          {{ t("refresh") }}
        </FluentButton>
      </div>
      <SelectField
        :model-value="data.groupId ?? ''"
        :label="t('testFlightSelectGroup')"
        :disabled="locked || !!code"
        @update:model-value="load($event)"
      >
        <option value="" disabled>{{ t("testFlightSelectGroup") }}</option>
        <option v-for="group in data.groups" :key="group.id" :value="group.id">
          {{ group.name }} ·
          {{ t(group.internal ? "testFlightGroupInternal" : "testFlightGroupExternal") }}
        </option>
      </SelectField>
      <p v-if="!data.groups.length">{{ t("testFlightNoPrivateGroups") }}</p>
      <template v-if="data.groupId">
        <p
          v-if="data.groups.find((group) => group.id === data?.groupId)?.internal"
          class="row-meta"
        >
          {{ t("testFlightInternalEligibility") }}
        </p>
        <p v-if="!data.canInvite" class="row-meta">{{ t("testFlightNoReadyBuild") }}</p>
        <form v-if="data.canInvite" class="tester-form" @submit.prevent="invite">
          <TextField
            v-model="email"
            type="email"
            maxlength="254"
            required
            autocomplete="email"
            :disabled="locked"
            >{{ t("testFlightEmail") }}</TextField
          >
          <FluentButton type="submit" tone="primary" :disabled="locked || !email.trim()">{{
            t("testFlightInvite")
          }}</FluentButton>
        </form>
        <p v-if="!data.testers.length">{{ t("testFlightTestersEmpty") }}</p>
        <ul v-else class="tester-list">
          <li v-for="tester in data.testers" :key="tester.id" class="tester-row">
            <span
              >{{ tester.email || t("testFlightUnknown") }} · {{ testerState(tester.state) }}</span
            >
            <div class="tester-actions">
              <FluentButton
                v-if="
                  data.canInvite &&
                  tester.email &&
                  (tester.state === 'INVITED' || tester.state === 'NOT_INVITED')
                "
                type="button"
                size="small"
                :disabled="locked"
                @click="testerAction('resend', tester.id)"
                >{{ t("testFlightResend") }}</FluentButton
              >
              <FluentButton
                type="button"
                size="small"
                tone="danger"
                :disabled="locked"
                @click="testerAction('remove', tester.id)"
                >{{ t("testFlightRemove") }}</FluentButton
              >
            </div>
          </li>
        </ul>
        <p v-if="data.truncated" class="row-meta">{{ t("testFlightTestersTruncated") }}</p>
        <div class="tester-row">
          <h4>{{ t("testFlightCodes") }}</h4>
          <div class="tester-actions">
            <a href="/testflight" target="_blank" rel="noopener noreferrer">{{
              t("testFlightRedeemLink")
            }}</a>
            <FluentButton
              type="button"
              :disabled="locked || !!code || !data.canInvite"
              @click="createCode"
              >{{ t("testFlightCreateCode") }}</FluentButton
            >
          </div>
        </div>
        <div v-if="code" class="code-result">
          <p>{{ t("testFlightCodeOnce") }}</p>
          <code>{{ code }}</code>
          <FluentButton type="button" size="small" @click="copy(code)">{{
            copied ? t("codeSigningLinkCopied") : t("testFlightCopyCode")
          }}</FluentButton>
          <FluentButton type="button" size="small" @click="code = ''">{{
            t("testFlightDismissCode")
          }}</FluentButton>
        </div>
        <p v-if="!data.codes.length">{{ t("testFlightCodesEmpty") }}</p>
        <ul v-else class="tester-list">
          <li v-for="item in data.codes" :key="item.id" class="tester-row">
            <span
              >•••• {{ item.hint }} · {{ d(item.expiresAt, "long")
              }}<template v-if="item.status === 'processing'">
                · {{ t("testFlightCodeProcessing") }}</template
              ></span
            >
            <FluentButton
              type="button"
              size="small"
              :disabled="locked || !!code"
              @click="revoke(item.id)"
              >{{ t("testFlightRevoke") }}</FluentButton
            >
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>
<style scoped>
.testers {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  overflow-wrap: anywhere;
}
.testers p,
.testers h4 {
  margin: 0;
}
.tester-form,
.tester-row,
.tester-actions,
.code-result {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-2);
}
.tester-form :deep(.text-field) {
  flex: 1 1 15rem;
  min-width: 0;
}
.tester-actions {
  align-items: center;
}
.code-result {
  align-items: center;
  background: var(--bg-subtle);
  padding: var(--space-3);
  border-radius: var(--radius-md);
}
.code-result p {
  flex: 1 0 100%;
}
.code-result code {
  user-select: all;
}
.tester-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.tester-row {
  justify-content: space-between;
  border-top: 1px solid var(--border-muted);
  padding: var(--space-2) 0;
}
.tester-heading {
  align-items: center;
  padding: 0;
  border: 0;
}
</style>
