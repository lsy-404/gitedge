<script setup lang="ts">
import { computed, onUnmounted, ref, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FluentButton } from "@platform-kit/fluent/vue";
import { signExtension } from "../lib/extensionSigning";
import NoticeBar from "./NoticeBar.vue";

const messages = {
  en: {
    title: "Sign a browser extension",
    intro:
      "Sign a ZIP in this browser with an RSA PKCS8 PEM key. GitEdge never uploads or stores the key, password or ZIP.",
    zip: "Extension ZIP",
    key: "Private key (PKCS8 PEM)",
    password: "Private key password",
    sign: "Sign and verify",
    busy: "Signing…",
    invalid: "Check the ZIP, manifest, private key, password and file size limits.",
    limits:
      "Choose a ZIP up to 32 MiB (128 MiB unpacked) with a Manifest V3 manifest.json at its root.",
    usage:
      "Edge Add-ons and standard Chrome Web Store submissions use the original ZIP. Use the CRX for Chrome Verified CRX Uploads or compatible self-hosted enterprise distribution. Browser installation policies apply. The CRX key ID can differ from the store item ID.",
    download: "Download CRX",
    public: "Download public key",
    id: "CRX key ID",
    version: "Version",
    ready: "Signature verified locally.",
  },
  zh: {
    title: "签名浏览器扩展",
    intro: "使用 RSA PKCS8 PEM 私钥在浏览器内签名。GitEdge 不上传或保存私钥、密码和压缩包。",
    zip: "扩展 ZIP",
    key: "私钥（PKCS8 PEM）",
    password: "私钥密码",
    sign: "签名并验证",
    busy: "签名中…",
    invalid: "请检查 ZIP、清单、私钥、密码和文件大小。",
    limits: "ZIP 上限 32 MiB，解压总量上限 128 MiB。根目录须包含 Manifest V3 的 manifest.json。",
    usage:
      "Edge 扩展商店和普通 Chrome 网上应用店提交使用原始 ZIP。CRX 可用于 Chrome Verified CRX Uploads 或兼容的企业自托管分发。安装受浏览器策略限制。CRX 密钥 ID 可以与商店项目 ID 不同。",
    download: "下载 CRX",
    public: "下载公钥",
    id: "CRX 密钥 ID",
    version: "版本",
    ready: "签名已在本地验证。",
  },
};
const props = defineProps<{ active: boolean }>();
const { locale } = useI18n();
const text = computed(() =>
  locale.value.toLowerCase().startsWith("zh") ? messages.zh : messages.en
);
const zip = ref<File | null>(null);
const key = ref<File | null>(null);
const keyInput = useTemplateRef<HTMLInputElement>("privateKeyInput");
const passwordInput = useTemplateRef<HTMLInputElement>("passwordInput");
const encrypted = ref(false);
const result = ref<{ id: string; version: string; crxUrl: string; keyUrl: string } | null>(null);
const busy = ref(false);
const error = ref(false);
function clearResult() {
  if (result.value) {
    URL.revokeObjectURL(result.value.crxUrl);
    URL.revokeObjectURL(result.value.keyUrl);
    result.value = null;
  }
}
async function select(kind: "zip" | "key", event: Event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  clearResult();
  error.value = false;
  const file = input.files?.[0] ?? null;
  if (kind === "zip") {
    zip.value = file;
    return;
  }
  key.value = null;
  encrypted.value = false;
  if (passwordInput.value) passwordInput.value.value = "";
  if (!file) return;
  try {
    if (file.size > 32768) throw new Error("size");
    const pem = await file.text();
    if (!props.active || input.files?.[0] !== file) return;
    encrypted.value = /^\s*-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(pem);
    key.value = file;
  } catch {
    if (input.files?.[0] === file) {
      clearKey();
      error.value = true;
    }
  }
}
function clearKey() {
  key.value = null;
  encrypted.value = false;
  if (passwordInput.value) passwordInput.value.value = "";
  if (keyInput.value) keyInput.value.value = "";
}
async function sign() {
  if (!zip.value || !key.value || busy.value) return;
  busy.value = true;
  error.value = false;
  clearResult();
  try {
    if (zip.value.size > 32 * 1024 * 1024) throw new Error("size");
    const [archive, pem] = await Promise.all([zip.value.arrayBuffer(), key.value.text()]);
    if (!key.value) return;
    const output = await signExtension(new Uint8Array(archive), pem, passwordInput.value?.value);
    if (!key.value) return;
    result.value = {
      id: output.id,
      version: output.manifest.version,
      crxUrl: URL.createObjectURL(
        new Blob([output.crx], { type: "application/x-chrome-extension" })
      ),
      keyUrl: URL.createObjectURL(new Blob([output.publicKey], { type: "application/x-pem-file" })),
    };
  } catch {
    error.value = true;
  } finally {
    clearKey();
    busy.value = false;
  }
}
watch(
  () => props.active,
  (active) => {
    if (!active) clearKey();
  }
);
onUnmounted(() => {
  clearKey();
  clearResult();
});
</script>

<template>
  <section class="extension-signing" :aria-label="text.title">
    <h3>{{ text.title }}</h3>
    <p>{{ text.intro }}</p>
    <p class="row-meta">{{ text.limits }}</p>
    <p class="row-meta">{{ text.usage }}</p>
    <form class="extension-form" @submit.prevent="sign">
      <label
        >{{ text.zip }}
        <input
          type="file"
          accept=".zip,application/zip"
          :disabled="busy"
          required
          @change="select('zip', $event)"
      /></label>
      <label
        >{{ text.key }}
        <input
          ref="privateKeyInput"
          type="file"
          accept=".pem,application/x-pem-file,text/plain"
          :disabled="busy"
          required
          @change="select('key', $event)"
      /></label>
      <label v-if="encrypted"
        >{{ text.password }}
        <input ref="passwordInput" type="password" autocomplete="off" :disabled="busy"
      /></label>
      <FluentButton type="submit" :busy="busy" :disabled="busy || !zip || !key">{{
        busy ? text.busy : text.sign
      }}</FluentButton>
    </form>
    <NoticeBar v-if="error" intent="error">{{ text.invalid }}</NoticeBar>
    <div v-if="result" class="extension-result" role="status">
      <p>{{ text.ready }}</p>
      <p>
        {{ text.id }}: <code>{{ result.id }}</code>
      </p>
      <p>{{ text.version }}: {{ result.version }}</p>
      <div class="settings-actions">
        <a class="btn btn-sm" :href="result.crxUrl" download="extension.crx">{{ text.download }}</a>
        <a class="btn btn-sm" :href="result.keyUrl" download="extension-public.pem">{{
          text.public
        }}</a>
      </div>
    </div>
  </section>
</template>
<style scoped>
.extension-signing {
  display: grid;
  gap: var(--space-3);
}
.extension-signing h3,
.extension-signing p {
  margin: 0;
}
.extension-form {
  display: grid;
  gap: var(--space-3);
  justify-items: start;
}
.extension-form label {
  display: grid;
  gap: var(--space-1);
  max-width: 100%;
}
.extension-form input {
  max-width: 100%;
}
.extension-result {
  display: grid;
  gap: var(--space-2);
  overflow-wrap: anywhere;
}
</style>
