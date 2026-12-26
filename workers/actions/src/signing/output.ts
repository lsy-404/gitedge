import { z } from "zod";
import {
  SIGNING_RETENTION_MS,
  SigningRequestSchema,
  type SigningRequest,
} from "../../../../packages/contracts/src/signing";
import { iosVerificationSchema } from "../../../../packages/contracts/signing-native.mjs";
import { base64UrlToBytes, bytesToBase64Url } from "../../../../src/worker/common/encoding";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import { coordinator } from "./coordinator";
import type { SigningEnv } from "./types";

const SHARE_KEY_INFO = "gitedge-signing-share";
const SHARED_ROUTE =
  /^\/signing\/shared\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{43})\/(file|manifest\.plist|install)$/;

const ARTIFACTS: Partial<
  Record<SigningRequest["stage"], { entry: string; extension: string; type: string }>
> = {
  ios_sign: { entry: "signed.ipa", extension: "ipa", type: "application/octet-stream" },
  android_sign: {
    entry: "signed.apk",
    extension: "apk",
    type: "application/vnd.android.package-archive",
  },
};

export function signingObjectKey(
  ownerId: string,
  repositoryId: string,
  requestId: string,
  object: string
) {
  return `signing/${ownerId}/${repositoryId}/${requestId}/${object}.zip`;
}

let shareKey: { secret: string; key: Promise<CryptoKey> } | null = null;

function signingShareKey(env: SigningEnv): Promise<CryptoKey> {
  const secret = env.SIGNING_ENCRYPTION_KEY;
  if (shareKey?.secret !== secret)
    shareKey = {
      secret,
      key: crypto.subtle
        .importKey("raw", base64UrlToBytes(secret), "HKDF", false, ["deriveKey"])
        .then((base) =>
          crypto.subtle.deriveKey(
            {
              name: "HKDF",
              hash: "SHA-256",
              salt: new Uint8Array(0),
              info: new TextEncoder().encode(SHARE_KEY_INFO),
            },
            base,
            { name: "HMAC", hash: "SHA-256", length: 256 },
            false,
            ["sign", "verify"]
          )
        ),
    };
  return shareKey.key;
}

const sharePayload = (ownerId: string, repositoryId: string, requestId: string) =>
  new TextEncoder().encode(`${ownerId}:${repositoryId}:${requestId}`);

/** The unauthenticated link base for a finished request; it stops working when the output is released. */
export async function signingSharePath(
  env: SigningEnv,
  request: Pick<SigningRequest, "ownerId" | "repositoryId" | "id">
): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingShareKey(env),
    sharePayload(request.ownerId, request.repositoryId, request.id)
  );
  return `/api/actions/signing/shared/${request.ownerId}/${request.repositoryId}/${request.id}/${bytesToBase64Url(new Uint8Array(signature))}`;
}

export function signingOutputAvailable(state: SigningRequest, now = Date.now()): boolean {
  return (
    state.state === "succeeded" &&
    !!state.outputDigest &&
    !!state.outputSize &&
    state.completedAt !== null &&
    state.completedAt + SIGNING_RETENTION_MS > now
  );
}

export async function signingRequestState(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  requestId: string
): Promise<SigningRequest | null> {
  const response = await coordinator(env, ownerId).fetch(
    new Request(`https://signing.internal/requests/${encodeURIComponent(requestId)}`, {
      headers: { "X-Signing-Owner": ownerId, "X-Signing-Repository": repositoryId },
    })
  );
  if (!response.ok) return null;
  const value = z
    .object({ request: SigningRequestSchema.optional() })
    .parse(await readJsonLimited(response, 16_384));
  return value.request ?? null;
}

interface StoredEntry {
  offset: number;
  length: number;
}

async function readRange(bucket: R2Bucket, key: string, offset: number, length: number) {
  const object = await bucket.get(key, { range: { offset, length } });
  if (!object) return null;
  return new Uint8Array(await object.arrayBuffer());
}

/** Locates an uncompressed entry of the runner's stored-only output archive. */
async function storedEntry(
  bucket: R2Bucket,
  key: string,
  size: number,
  name: string
): Promise<StoredEntry | null> {
  const tailLength = Math.min(size, 22 + 0xffff);
  const tailOffset = size - tailLength;
  const tail = await readRange(bucket, key, tailOffset, tailLength);
  if (!tail) return null;
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let end = -1;
  for (let index = tail.length - 22; index >= 0; index--)
    if (tailView.getUint32(index, true) === 0x06054b50) {
      end = index;
      break;
    }
  if (end < 0) return null;
  const directorySize = tailView.getUint32(end + 12, true);
  const directoryOffset = tailView.getUint32(end + 16, true);
  if (directoryOffset + directorySize > size) return null;
  const directory =
    directoryOffset >= tailOffset
      ? tail.subarray(directoryOffset - tailOffset, directoryOffset - tailOffset + directorySize)
      : await readRange(bucket, key, directoryOffset, directorySize);
  if (!directory) return null;
  const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const decoder = new TextDecoder();
  for (let at = 0; at + 46 <= directory.length && view.getUint32(at, true) === 0x02014b50;) {
    const nameLength = view.getUint16(at + 28, true);
    const next =
      at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (decoder.decode(directory.subarray(at + 46, at + 46 + nameLength)) === name) {
      const compressed = view.getUint32(at + 20, true);
      if (view.getUint16(at + 10, true) !== 0 || compressed !== view.getUint32(at + 24, true))
        return null;
      const localOffset = view.getUint32(at + 42, true);
      const local = await readRange(bucket, key, localOffset, 30);
      if (!local) return null;
      const localView = new DataView(local.buffer, local.byteOffset, local.byteLength);
      if (localView.getUint32(0, true) !== 0x04034b50) return null;
      const offset =
        localOffset + 30 + localView.getUint16(26, true) + localView.getUint16(28, true);
      return offset + compressed <= size ? { offset, length: compressed } : null;
    }
    at = next;
  }
  return null;
}

const gone = () => errorResponse(410, "gone", "Signing output is no longer available.");

/** Machine clients verify the complete ZIP, including verification.json, against the signing receipt. */
export async function signingArtifactResponse(
  env: SigningEnv,
  state: SigningRequest,
  format: "file" | "archive"
): Promise<Response> {
  const key = signingObjectKey(state.ownerId, state.repositoryId, state.id, state.stage);
  const name = `${state.profile}-${state.id.slice(0, 8)}`;
  const artifact = format === "file" ? ARTIFACTS[state.stage] : undefined;
  if (!artifact) {
    const object = await env.SIGNING_ARTIFACTS.get(key);
    if (!object || object.size !== state.outputSize) return gone();
    return new Response(object.body, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(object.size),
        "Content-Disposition": `attachment; filename="${name}.zip"`,
        "X-Signing-Digest": state.outputDigest!,
        "Cache-Control": "no-store",
      },
    });
  }
  const entry = await storedEntry(env.SIGNING_ARTIFACTS, key, state.outputSize!, artifact.entry);
  if (!entry) return gone();
  const object = await env.SIGNING_ARTIFACTS.get(key, { range: entry });
  if (!object) return gone();
  return new Response(object.body, {
    headers: {
      "Content-Type": artifact.type,
      "Content-Length": String(entry.length),
      "Content-Disposition": `attachment; filename="${name}.${artifact.extension}"`,
      "Cache-Control": "no-store",
    },
  });
}

const iosVerification = z.object({ bundle_id: z.string(), version: z.string() });

async function readIosVerification(
  env: SigningEnv,
  state: SigningRequest
): Promise<Uint8Array | null> {
  const key = signingObjectKey(state.ownerId, state.repositoryId, state.id, state.stage);
  const entry = await storedEntry(
    env.SIGNING_ARTIFACTS,
    key,
    state.outputSize!,
    "verification.json"
  );
  if (!entry || entry.length > 65_536) return null;
  return readRange(env.SIGNING_ARTIFACTS, key, entry.offset, entry.length);
}

export async function signingIosDistributionResponse(
  env: SigningEnv,
  state: SigningRequest
): Promise<Response> {
  const bytes = await readIosVerification(env, state);
  if (!bytes) return gone();
  try {
    const parsed = iosVerificationSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!parsed.success || parsed.data.request_id !== state.id) return gone();
    const report = parsed.data;
    return dataResponse({
      teamId: report.team_id,
      bundleId: report.bundle_id,
      version: report.version,
      sha256: report.files[0].sha256,
    });
  } catch {
    return gone();
  }
}

const xml = (value: string) => value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);

async function installManifest(
  env: SigningEnv,
  state: SigningRequest,
  fileUrl: string
): Promise<Response> {
  const bytes = await readIosVerification(env, state);
  if (!bytes) return gone();
  const verification = iosVerification.parse(JSON.parse(new TextDecoder().decode(bytes)));
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${xml(fileUrl)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${xml(verification.bundle_id)}</string>
        <key>bundle-version</key>
        <string>${xml(verification.version)}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${xml(state.profile)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
`;
  return new Response(body, {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** Unauthenticated download and iOS install-manifest links for finished requests. */
export async function handleSharedSigning(request: Request, env: SigningEnv): Promise<Response> {
  const url = new URL(request.url);
  const match = SHARED_ROUTE.exec(url.pathname);
  if (!match) return errorResponse(404, "not_found", "Signing output was not found.");
  if (request.method !== "GET" && request.method !== "HEAD")
    return errorResponse(405, "method_not_allowed", "Signing operation is not supported.");
  const [, ownerId, repositoryId, requestId, token, file] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const valid = await crypto.subtle.verify(
    "HMAC",
    await signingShareKey(env),
    base64UrlToBytes(token),
    sharePayload(ownerId, repositoryId, requestId)
  );
  if (!valid) return errorResponse(404, "not_found", "Signing output was not found.");
  const state = await signingRequestState(env, ownerId, repositoryId, requestId);
  if (!state || !signingOutputAvailable(state)) return gone();
  if (file === "file") return signingArtifactResponse(env, state, "file");
  if (state.stage !== "ios_sign")
    return errorResponse(404, "not_found", "Signing output was not found.");
  const base = `${url.origin}/api/actions${url.pathname.replace(/[^/]+$/, "")}`;
  if (file === "install") {
    if (/\b(?:iPhone|iPad|iPod)\b/.test(request.headers.get("User-Agent") ?? ""))
      return new Response(null, {
        status: 302,
        headers: { Location: installUrl(base), "Cache-Control": "no-store" },
      });
    return installPage(state, base, request.headers.get("Accept-Language"));
  }
  return installManifest(env, state, `${base}file`);
}

const INSTALL_COPY = {
  zh: {
    lang: "zh-CN",
    install: "安装",
    download: "下载 IPA",
    hint: "请在 iPhone 或 iPad 的 Safari 中打开此页面，点击“安装”后到主屏幕查看进度。只有描述文件中登记过的设备可以安装。",
  },
  en: {
    lang: "en",
    install: "Install",
    download: "Download IPA",
    hint: "Open this page in Safari on an iPhone or iPad, tap Install, then watch the Home Screen. Only devices registered in the provisioning profile can install it.",
  },
};

const installUrl = (base: string) =>
  `itms-services://?action=download-manifest&url=${encodeURIComponent(`${base}manifest.plist`)}`;

function installPage(state: SigningRequest, base: string, language: string | null): Response {
  const copy = /^\s*zh/i.test(language ?? "") ? INSTALL_COPY.zh : INSTALL_COPY.en;
  const install = installUrl(base);
  const body = `<!DOCTYPE html>
<html lang="${copy.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${xml(state.profile)}</title>
<style>
body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;padding:48px 24px;text-align:center;color:#1d1d1f;background:#f5f5f7}
@media (prefers-color-scheme:dark){body{color:#f5f5f7;background:#1d1d1f}}
h1{font-size:24px;margin:0 0 32px}
a{display:block;max-width:320px;margin:0 auto 16px;padding:14px;border-radius:12px;text-decoration:none;font-weight:600}
.primary{background:#0071e3;color:#fff}
.secondary{color:#0071e3}
p{max-width:420px;margin:24px auto 0;font-size:14px;opacity:.7}
</style>
</head>
<body>
<h1>${xml(state.profile)}</h1>
<a class="primary" href="${xml(install)}">${copy.install}</a>
<a class="secondary" href="${xml(`${base}file`)}">${copy.download}</a>
<p>${copy.hint}</p>
</body>
</html>
`;
  return new Response(body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "X-Robots-Tag": "noindex",
    },
  });
}
