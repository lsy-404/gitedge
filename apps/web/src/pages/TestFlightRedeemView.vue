<script setup lang="ts">
import { ref } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import { api } from "../lib/api";
import { testFlightError } from "../lib/testFlightErrors";
import NoticeBar from "../components/NoticeBar.vue";
import TextField from "../components/TextField.vue";
import "../styles/auth.css";
const { t } = useI18n();
const code = ref("");
const email = ref("");
const busy = ref(false);
const done = ref(false);
const error = ref("");
async function redeem(): Promise<void> {
  if (busy.value || done.value) return;
  const normalized = code.value.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{20}$/.test(normalized)) {
    error.value = t("testFlightCodeInvalid");
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await api.redeemTestFlight(normalized, email.value.trim());
    done.value = true;
    code.value = "";
    email.value = "";
  } catch (cause) {
    error.value = testFlightError(cause, t);
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <section class="auth-page">
    <div class="auth-card">
      <h1>{{ t("testFlightRedeemTitle") }}</h1>
      <p v-if="done">{{ t("testFlightRedeemSuccess") }}</p>
      <form v-else class="form-stack" @submit.prevent="redeem">
        <p class="row-meta">{{ t("testFlightRedeemHelp") }}</p>
        <NoticeBar v-if="error" intent="error">{{ error }}</NoticeBar>
        <TextField
          v-model="code"
          required
          autocomplete="off"
          maxlength="64"
          autocapitalize="characters"
          spellcheck="false"
          :disabled="busy"
          placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
          >{{ t("testFlightCode") }}</TextField
        >
        <TextField
          v-model="email"
          type="email"
          required
          maxlength="254"
          autocomplete="email"
          :disabled="busy"
          >{{ t("testFlightEmail") }}</TextField
        >
        <div class="form-actions">
          <FluentButton type="submit" tone="primary" :busy="busy" :disabled="busy">{{
            t("testFlightRedeem")
          }}</FluentButton>
        </div>
      </form>
    </div>
  </section>
</template>
