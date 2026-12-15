import { z } from "zod";
import {
  SIGNING_RETENTION_MS,
  SigningRequestSchema,
  type SigningRequest,
} from "../../../../packages/contracts/src/signing";
import { base64UrlToBytes, bytesToBase64Url } from "../../../../src/worker/common/encoding";
import { errorResponse } from "../../../../src/worker/common/http";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import { coordinator } from "./coordinator";
import type { SigningEnv } from "./types";

const SHARE_KEY_INFO = "gitedge-signing-share";
const SHARED_ROUTE =
  /^\/signing\/shared\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{43})\/(file|manifest\.plist)$/;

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

/** Serves the signed app itself for app stages and the whole output archive otherwise. */
export async function signingArtifactResponse(
  env: SigningEnv,
  state: SigningRequest
): Promise<Response> {
  const key = signingObjectKey(state.ownerId, state.repositoryId, state.id, state.stage);
  const name = `${state.profile}-${state.id.slice(0, 8)}`;
  const artifact = ARTIFACTS[state.stage];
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

const xml = (value: string) => value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);

async function installManifest(
  env: SigningEnv,
  state: SigningRequest,
  fileUrl: string
): Promise<Response> {
  const key = signingObjectKey(state.ownerId, state.repositoryId, state.id, state.stage);
  const entry = await storedEntry(
    env.SIGNING_ARTIFACTS,
    key,
    state.outputSize!,
    "verification.json"
  );
  if (!entry || entry.length > 65_536) return gone();
  const bytes = await readRange(env.SIGNING_ARTIFACTS, key, entry.offset, entry.length);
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
  if (file === "file") return signingArtifactResponse(env, state);
  if (state.stage !== "ios_sign")
    return errorResponse(404, "not_found", "Signing output was not found.");
  return installManifest(
    env,
    state,
    `${url.origin}/api/actions${url.pathname.replace(/manifest\.plist$/, "file")}`
  );
}
