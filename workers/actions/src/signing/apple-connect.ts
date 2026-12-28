import { z } from "zod";
import type { SigningApplicationBundle } from "../../../../packages/contracts/src/signing";
import { base64ToBytes, bytesToBase64Url } from "../../../../src/worker/common/encoding";
import { readJsonLimited } from "../../../../src/worker/common/readText";

export interface AppleConnectKey {
  key_id: string;
  issuer_id: string;
  private_key: string;
}

export interface AppleProvisionInput {
  key: AppleConnectKey;
  certificate: string;
  bundles: SigningApplicationBundle[];
}

export interface AppleProvisionedProfile {
  bundleId: string;
  profile: string;
  expiresAt: number | null;
}

export type AppleProvisionResult =
  { ok: true; profiles: AppleProvisionedProfile[]; notes: string[] } | Failure;

interface Failure {
  ok: false;
  status?: number;
  step?: "certificate" | "devices" | "bundle" | "capabilities" | "profile";
  code: string;
  detail: string;
}

type Outcome<T> = { ok: true; value: T } | Failure;

export type { Client as AppleConnectClient, Outcome as AppleConnectResult };
const API_ORIGIN = "https://api.appstoreconnect.apple.com";
export { API_ORIGIN as APPLE_CONNECT_ORIGIN };
const REQUEST_TIMEOUT_MS = 15_000;
const LIST_BODY_BYTES = 4_194_304;
const ITEM_BODY_BYTES = 1_048_576;
const ERROR_BODY_BYTES = 65_536;
const MAX_PAGES = 5;
const MAX_DEVICES = 200;
const DETAIL_LIMIT = 300;
const UNAUTHORIZED_HINT =
  "Provisioning needs a team key with a role allowed to manage certificates, identifiers and profiles";

const CAPABILITY_TYPES = new Set([
  "ICLOUD",
  "IN_APP_PURCHASE",
  "GAME_CENTER",
  "PUSH_NOTIFICATIONS",
  "WALLET",
  "INTER_APP_AUDIO",
  "MAPS",
  "ASSOCIATED_DOMAINS",
  "PERSONAL_VPN",
  "APP_GROUPS",
  "HEALTHKIT",
  "HOMEKIT",
  "WIRELESS_ACCESSORY_CONFIGURATION",
  "APPLE_PAY",
  "DATA_PROTECTION",
  "SIRIKIT",
  "NETWORK_EXTENSIONS",
  "MULTIPATH",
  "HOT_SPOT",
  "NFC_TAG_READING",
  "CLASSKIT",
  "AUTOFILL_CREDENTIAL_PROVIDER",
  "ACCESS_WIFI_INFORMATION",
  "NETWORK_CUSTOM_PROTOCOL",
  "COREMEDIA_HLS_LOW_LATENCY",
  "SYSTEM_EXTENSION_INSTALL",
  "USER_MANAGEMENT",
  "APPLE_ID_AUTH",
]);

const pagingSchema = z.object({ links: z.object({ next: z.string().optional() }) });

const certificateSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({ certificateContent: z.string().optional() }),
});
const deviceSchema = z.object({ id: z.string().min(1) });
const bundleIdSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({
    identifier: z.string(),
    platform: z.enum(["IOS", "MAC_OS", "UNIVERSAL"]),
  }),
});
const capabilitySchema = z.object({
  attributes: z.object({ capabilityType: z.string() }),
});
const profileListItemSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({ name: z.string() }),
});
const createdBundleSchema = z.object({ data: bundleIdSchema });
const createdProfileSchema = z.object({
  data: z.object({
    attributes: z.object({
      profileContent: z.string().min(1),
      expirationDate: z.string().optional(),
      profileState: z.enum(["ACTIVE", "INVALID"]).optional(),
    }),
  }),
});
const errorBodySchema = z.object({
  errors: z.array(z.object({ code: z.string().optional(), detail: z.string().optional() })),
});

function failure(code: string, detail: string): Failure {
  return { ok: false, code, detail: detail.slice(0, DETAIL_LIMIT) };
}

function pageSchema<T extends z.ZodType>(item: T) {
  return pagingSchema.extend({ data: z.array(item) });
}

async function signToken(key: AppleConnectKey): Promise<Outcome<string>> {
  try {
    const pem = key.private_key.replace(
      /-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,
      ""
    );
    const imported = await crypto.subtle.importKey(
      "pkcs8",
      base64ToBytes(pem),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const encoder = new TextEncoder();
    const now = Math.floor(Date.now() / 1000);
    const header = bytesToBase64Url(
      encoder.encode(JSON.stringify({ alg: "ES256", kid: key.key_id, typ: "JWT" }))
    );
    const payload = bytesToBase64Url(
      encoder.encode(
        JSON.stringify({ iss: key.issuer_id, aud: "appstoreconnect-v1", iat: now, exp: now + 600 })
      )
    );
    const input = `${header}.${payload}`;
    const signature = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, imported, encoder.encode(input))
    );
    return { ok: true, value: `${input}.${bytesToBase64Url(signature)}` };
  } catch {
    return failure("apple_connect_key_invalid", "The App Store Connect private key cannot be used");
  }
}

class Client {
  constructor(private readonly token: string) {}

  async send(
    method: "GET" | "POST" | "DELETE",
    url: string,
    body?: unknown
  ): Promise<Outcome<unknown>> {
    if (!url.startsWith(`${API_ORIGIN}/`))
      return failure("apple_connect_response_invalid", "Unexpected App Store Connect origin");
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return failure("apple_connect_unavailable", "App Store Connect did not respond");
    }
    if (response.status === 204) {
      await response.body?.cancel();
      return { ok: true, value: null };
    }
    if (!response.ok) return httpFailure(response);
    const value = await readJsonLimited(
      response,
      method === "GET" ? LIST_BODY_BYTES : ITEM_BODY_BYTES
    );
    if (value === null) {
      return failure(
        "apple_connect_response_invalid",
        "App Store Connect returned an unreadable response"
      );
    }
    return { ok: true, value };
  }

  async parsed<T extends z.ZodType>(
    method: "GET" | "POST",
    url: string,
    schema: T,
    body?: unknown
  ): Promise<Outcome<z.infer<T>>> {
    const result = await this.send(method, url, body);
    if (!result.ok) return result;
    const checked = schema.safeParse(result.value);
    if (!checked.success) {
      return failure(
        "apple_connect_response_invalid",
        "App Store Connect returned an unexpected response"
      );
    }
    return { ok: true, value: checked.data };
  }

  async list<T extends z.ZodType>(
    path: string,
    query: Record<string, string>,
    item: T,
    cap: number
  ): Promise<Outcome<{ items: z.infer<T>[]; truncated: boolean }>> {
    const items: z.infer<T>[] = [];
    let url: string | undefined = `${API_ORIGIN}${path}?${new URLSearchParams(query)}`;
    for (let page = 0; url; page += 1) {
      if (page >= MAX_PAGES || items.length >= cap)
        return { ok: true, value: { items, truncated: true } };
      const result: Outcome<{ data: z.infer<T>[]; links: { next?: string } }> = await this.parsed(
        "GET",
        url,
        pageSchema(item)
      );
      if (!result.ok) return result;
      items.push(...result.value.data);
      const next: string | undefined = result.value.links.next;
      if (next !== undefined && !next.startsWith(`${API_ORIGIN}/`)) {
        return failure(
          "apple_connect_response_invalid",
          "App Store Connect returned an unexpected link"
        );
      }
      url = next;
    }
    return { ok: true, value: { items: items.slice(0, cap), truncated: items.length > cap } };
  }
}

async function httpFailure(response: Response): Promise<Failure> {
  const status = response.status;
  const body = await readJsonLimited(response, ERROR_BODY_BYTES);
  const errors = errorBodySchema.safeParse(body);
  const first = errors.success ? errors.data.errors[0] : undefined;
  if (status === 401 || status === 403) {
    return failure(
      "apple_connect_unauthorized",
      `${first?.code ? `${first.code}: ` : ""}${UNAUTHORIZED_HINT} (HTTP ${status})`
    );
  }
  if (status === 429 || status >= 500) {
    return failure(
      "apple_connect_unavailable",
      `App Store Connect is unavailable (HTTP ${status})`
    );
  }
  const reason = [first?.code, first?.detail].filter(Boolean).join(": ");
  return { ...failure("apple_connect_rejected", reason || `Rejected with HTTP ${status}`), status };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

function decodeCertificate(value: string): Uint8Array | null {
  try {
    return base64ToBytes(value.replace(/\s/g, ""));
  } catch {
    return null;
  }
}

async function findCertificate(client: Client, certificate: string): Promise<Outcome<string>> {
  const wanted = decodeCertificate(certificate);
  const missing = failure(
    "apple_certificate_not_found",
    "The team has no Apple Development certificate matching the stored certificate"
  );
  if (!wanted) return missing;
  const listed = await client.list(
    "/v1/certificates",
    { "filter[certificateType]": "DEVELOPMENT,IOS_DEVELOPMENT", limit: "200" },
    certificateSchema,
    MAX_PAGES * 200
  );
  if (!listed.ok) return listed;
  for (const item of listed.value.items) {
    const content = item.attributes.certificateContent;
    const bytes = content === undefined ? null : decodeCertificate(content);
    if (bytes && sameBytes(bytes, wanted)) return { ok: true, value: item.id };
  }
  return missing;
}

async function ensureBundleId(
  client: Client,
  bundle: SigningApplicationBundle
): Promise<Outcome<string>> {
  const listed = await client.list(
    "/v1/bundleIds",
    {
      "filter[identifier]": bundle.identifier,
      "fields[bundleIds]": "identifier,name,platform",
      limit: "200",
    },
    bundleIdSchema,
    MAX_PAGES * 200
  );
  if (!listed.ok) return listed;
  const existing = listed.value.items.find(
    (item) => item.attributes.identifier === bundle.identifier
  );
  if (existing) {
    if (existing.attributes.platform === "MAC_OS") {
      return failure(
        "apple_bundle_platform_mismatch",
        `${bundle.identifier} is registered for macOS only and cannot get an iOS profile`
      );
    }
    return { ok: true, value: existing.id };
  }
  const created = await client.parsed("POST", `${API_ORIGIN}/v1/bundleIds`, createdBundleSchema, {
    data: {
      type: "bundleIds",
      attributes: { identifier: bundle.identifier, name: bundle.name, platform: "IOS" },
    },
  });
  return created.ok ? { ok: true, value: created.value.data.id } : created;
}

async function ensureCapabilities(
  client: Client,
  bundleId: string,
  bundle: SigningApplicationBundle
): Promise<Outcome<null>> {
  const requested = [...new Set(bundle.capabilities)];
  if (requested.length === 0) return { ok: true, value: null };
  for (const capability of requested) {
    if (!CAPABILITY_TYPES.has(capability)) {
      return failure(
        "apple_capability_rejected",
        `${capability} is not an App Store Connect capability (${bundle.identifier})`
      );
    }
  }
  const enabled = await client.list(
    `/v1/bundleIds/${encodeURIComponent(bundleId)}/bundleIdCapabilities`,
    {},
    capabilitySchema,
    MAX_PAGES * 200
  );
  if (!enabled.ok) return enabled;
  const present = new Set(enabled.value.items.map((item) => item.attributes.capabilityType));
  for (const capability of requested) {
    if (present.has(capability)) continue;
    const result = await client.send("POST", `${API_ORIGIN}/v1/bundleIdCapabilities`, {
      data: {
        type: "bundleIdCapabilities",
        attributes: { capabilityType: capability },
        relationships: { bundleId: { data: { type: "bundleIds", id: bundleId } } },
      },
    });
    if (result.ok) continue;
    if (result.code !== "apple_connect_rejected") return result;
    return failure(
      "apple_capability_rejected",
      `${capability} on ${bundle.identifier}: ${result.detail}`
    );
  }
  return { ok: true, value: null };
}

async function replaceProfile(
  client: Client,
  name: string,
  bundleId: string,
  certificateId: string,
  deviceIds: string[]
): Promise<Outcome<Omit<AppleProvisionedProfile, "bundleId"> & { state: string | undefined }>> {
  const old = await client.list(
    "/v1/profiles",
    {
      "filter[name]": name,
      "filter[profileType]": "IOS_APP_DEVELOPMENT",
      "fields[profiles]": "name",
      limit: "200",
    },
    profileListItemSchema,
    MAX_PAGES * 200
  );
  if (!old.ok) return old;
  for (const profile of old.value.items) {
    if (profile.attributes.name !== name) continue;
    const removed = await client.send(
      "DELETE",
      `${API_ORIGIN}/v1/profiles/${encodeURIComponent(profile.id)}`
    );
    if (!removed.ok && removed.code !== "apple_connect_rejected") return removed;
  }
  const created = await client.parsed("POST", `${API_ORIGIN}/v1/profiles`, createdProfileSchema, {
    data: {
      type: "profiles",
      attributes: { name, profileType: "IOS_APP_DEVELOPMENT" },
      relationships: {
        bundleId: { data: { type: "bundleIds", id: bundleId } },
        certificates: { data: [{ type: "certificates", id: certificateId }] },
        devices: { data: deviceIds.map((id) => ({ type: "devices", id })) },
      },
    },
  });
  if (!created.ok) return created;
  const { profileContent, expirationDate, profileState } = created.value.data.attributes;
  const expires = expirationDate === undefined ? Number.NaN : Date.parse(expirationDate);
  return {
    ok: true,
    value: {
      profile: profileContent,
      expiresAt: Number.isNaN(expires) ? null : expires,
      state: profileState,
    },
  };
}

export async function appleConnectClient(key: AppleConnectKey): Promise<Outcome<Client>> {
  const token = await signToken(key);
  return token.ok ? { ok: true, value: new Client(token.value) } : token;
}

export async function provisionIosDevelopmentProfiles(
  input: AppleProvisionInput
): Promise<AppleProvisionResult> {
  const connected = await appleConnectClient(input.key);
  if (!connected.ok) return connected;
  const client = connected.value;
  const notes: string[] = [];

  const certificate = await findCertificate(client, input.certificate);
  if (!certificate.ok) return { ...certificate, step: "certificate" };

  const devices = await client.list(
    "/v1/devices",
    { "filter[platform]": "IOS", "filter[status]": "ENABLED", limit: "200" },
    deviceSchema,
    MAX_DEVICES
  );
  if (!devices.ok) return { ...devices, step: "devices" };
  if (devices.value.items.length === 0) {
    return failure("apple_devices_missing", "The team has no enabled iOS devices registered");
  }
  if (devices.value.truncated) {
    notes.push(`Only the first ${MAX_DEVICES} enabled iOS devices were included in the profiles.`);
  }
  const deviceIds = devices.value.items.map((device) => device.id);

  const profiles: AppleProvisionedProfile[] = [];
  for (const bundle of input.bundles) {
    const bundleId = await ensureBundleId(client, bundle);
    if (!bundleId.ok) return { ...bundleId, step: "bundle" };
    const capabilities = await ensureCapabilities(client, bundleId.value, bundle);
    if (!capabilities.ok) return { ...capabilities, step: "capabilities" };
    if (bundle.capabilities.includes("APP_GROUPS")) {
      notes.push(
        `${bundle.identifier}: create the App Group in the Apple Developer portal and assign it to this App ID (the API has no endpoint for it), then run provisioning again.`
      );
    }
    const profile = await replaceProfile(
      client,
      `GitEdge ${bundle.identifier}`,
      bundleId.value,
      certificate.value,
      deviceIds
    );
    if (!profile.ok) return { ...profile, step: "profile" };
    if (profile.value.state === "INVALID") {
      return failure(
        "apple_connect_rejected",
        `Apple created an invalid profile for ${bundle.identifier}`
      );
    }
    profiles.push({
      bundleId: bundle.identifier,
      profile: profile.value.profile,
      expiresAt: profile.value.expiresAt,
    });
  }
  return { ok: true, profiles, notes };
}
