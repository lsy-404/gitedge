<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { SecuritySummary } from "../../../../packages/contracts/src/security";
import { api, errorMessage, ssoAuthorizationUrl } from "../lib/api";
import { REAUTH_CHANNEL, REAUTH_COMPLETE_PATH, type ReauthResult } from "../lib/reauth";
import { securityErrorMessage } from "../lib/security";
import { passkeyPromptCancelled, promptPasskeyAuthentication } from "../lib/webauthn";
import NoticeBar from "./NoticeBar.vue";
import TextField from "./TextField.vue";

const props = defineProps<{ summary: SecuritySummary }>();
const emit = defineEmits<{ confirmed: [] }>();
const { t } = useI18n();

type Method = SecuritySummary["recentAuth"]["methods"][number];
const available = computed(() => props.summary.recentAuth.methods);
const ssoProviders = computed(() => props.summary.recentAuth.sso);
const method = ref<Method>(available.value[0] ?? "password");
const value = ref("");
const busy = ref(false);
const error = ref("");
const busyProviderId = ref("");
const ssoError = ref("");

function callbackError(code: string): string {
  if (code === "sso_reauth_mismatch") return t("reauthSsoMismatch");
  if (code === "sso_expired") return t("reauthSsoExpired");
  return code.startsWith("sso_") ? t("reauthSsoFailed") : "";
}

const labels = {
  password: "password",
  totp: "secondFactorTotp",
  passkey: "secondFactorPasskey",
  recovery: "secondFactorRecovery",
} as const;

let stopListening = (): void => {};

onBeforeUnmount(() => stopListening());

type Provider = SecuritySummary["recentAuth"]["sso"][number];

function finish(result: ReauthResult, provider: Provider, pending: StepUp | null): void {
  if (result.status === "confirmed") {
    stopListening();
    emit("confirmed");
  } else if (result.status === "verified") {
    if (!pending || result.request !== pending.requestId) return;
    stopListening();
    void redeem(provider, pending, result.ticket);
    return;
  } else {
    stopListening();
    ssoError.value =
      result.error === "cancelled"
        ? t("reauthStepUpCancelled")
        : callbackError(result.error) || t("reauthSsoFailed");
  }
  busyProviderId.value = "";
}

type StepUp = { requestId: string; nonce: string; origin: string };

async function redeem(provider: Provider, pending: StepUp, ticket: string): Promise<void> {
  try {
    await api.completeSsoStepUp(provider.id, {
      requestId: pending.requestId,
      ticket,
      nonce: pending.nonce,
    });
    emit("confirmed");
  } catch (cause) {
    ssoError.value = errorMessage(cause, t, {}, "reauthSsoFailed");
  } finally {
    busyProviderId.value = "";
  }
}

async function verifyWithSso(provider: Provider): Promise<void> {
  ssoError.value = "";
  stopListening();
  // Opened synchronously inside the click so the browser does not block it.
  const popup = window.open("", "gitedge-reauth", "popup,width=480,height=680");
  if (!popup) {
    ssoError.value = t("reauthPopupBlocked");
    return;
  }
  busyProviderId.value = provider.id;
  let pending: StepUp | null = null;
  // The identity provider posts the step-up result to the opener; a redirect back to this site arrives on the channel.
  const channel = new BroadcastChannel(REAUTH_CHANNEL);
  channel.onmessage = (event: MessageEvent<ReauthResult>) => finish(event.data, provider, pending);
  const onMessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: unknown;
      request?: unknown;
      ticket?: unknown;
      error?: unknown;
    };
    if (!pending || event.origin !== pending.origin || event.source !== popup) return;
    if (data?.type !== "voidcarve-verification" || data.request !== pending.requestId) return;
    finish(
      typeof data.ticket === "string"
        ? { status: "verified", request: pending.requestId, ticket: data.ticket }
        : { status: "failed", error: String(data.error ?? "") },
      provider,
      pending
    );
  };
  window.addEventListener("message", onMessage);
  // Re-enable the button when the window is closed early; a late result still arrives.
  const watcher = setInterval(() => {
    if (!popup.closed) return;
    clearInterval(watcher);
    if (busyProviderId.value === provider.id) busyProviderId.value = "";
  }, 500);
  stopListening = () => {
    clearInterval(watcher);
    channel.close();
    window.removeEventListener("message", onMessage);
  };
  try {
    if (provider.stepUp) {
      const started = await api.ssoStepUp(provider.id);
      const target = ssoAuthorizationUrl(started.url);
      if (!target) throw new Error("reauth_target_invalid");
      pending = { requestId: started.requestId, nonce: started.nonce, origin: target.origin };
      popup.location.href = target.href;
    } else {
      const response = await api.reauthSso(provider.id, REAUTH_COMPLETE_PATH);
      const target = ssoAuthorizationUrl(response.url);
      if (!target) throw new Error("reauth_target_invalid");
      popup.location.href = target.href;
    }
  } catch (cause) {
    popup.close();
    stopListening();
    busyProviderId.value = "";
    ssoError.value = errorMessage(cause, t, {}, "reauthSsoStartError");
  }
}

async function submit(): Promise<void> {
  busy.value = true;
  error.value = "";
  try {
    if (method.value === "password") {
      await api.reauthenticate({ method: "password", password: value.value });
    } else if (method.value === "passkey") {
      const { options } = await api.reauthPasskeyOptions();
      const response = await promptPasskeyAuthentication(options);
      await api.reauthenticate({ method: "passkey", response });
    } else {
      await api.reauthenticate({ method: method.value, code: value.value.trim() });
    }
    value.value = "";
    emit("confirmed");
  } catch (cause) {
    error.value = passkeyPromptCancelled(cause)
      ? t("passkeyCancelled")
      : securityErrorMessage(cause, t, { 401: "reauthRejected", 429: "authRateLimited" });
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="box" aria-labelledby="reauth-title">
    <header class="box-header">
      <h3 id="reauth-title">{{ t("reauthTitle") }}</h3>
    </header>
    <p v-if="!available.length && !ssoProviders.length" class="box-form muted">
      {{ t("reauthUnavailable") }}
    </p>
    <form v-if="available.length" class="box-form form-stack" @submit.prevent="submit">
      <p class="muted">{{ t("reauthDescription") }}</p>
      <fieldset v-if="available.length > 1" class="security-choices">
        <legend class="field-label">{{ t("reauthMethod") }}</legend>
        <label v-for="item in available" :key="item" class="inline-choice">
          <input
            v-model="method"
            type="radio"
            name="reauth-method"
            :value="item"
            @change="value = ''"
          />
          {{ t(labels[item]) }}
        </label>
      </fieldset>
      <TextField
        v-if="method !== 'passkey'"
        :key="method"
        v-model="value"
        required
        :type="method === 'password' ? 'password' : 'text'"
        :autocomplete="method === 'password' ? 'current-password' : 'one-time-code'"
        spellcheck="false"
        >{{ t(labels[method]) }}</TextField
      >
      <NoticeBar v-if="error" intent="error">{{ error }}</NoticeBar>
      <div class="form-actions">
        <FluentButton type="submit" tone="primary" :disabled="busy">
          {{ busy ? t("loading") : t("reauthConfirm") }}
        </FluentButton>
      </div>
    </form>
    <div v-if="ssoProviders.length" class="box-form form-stack">
      <p v-if="!available.length" class="muted">{{ t("reauthSsoDescription") }}</p>
      <p class="muted">{{ t("reauthSsoHint") }}</p>
      <NoticeBar v-if="ssoError" intent="error">{{ ssoError }}</NoticeBar>
      <div class="form-actions">
        <FluentButton
          v-for="provider in ssoProviders"
          :key="provider.id"
          type="button"
          :disabled="Boolean(busyProviderId)"
          @click="verifyWithSso(provider)"
        >
          {{
            busyProviderId === provider.id
              ? t("loading")
              : t("reauthSso", { label: provider.label })
          }}
        </FluentButton>
      </div>
    </div>
  </section>
</template>
