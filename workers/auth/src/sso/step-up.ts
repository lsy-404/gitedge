import { z } from "zod";
import type { TrustedUser } from "../../../../packages/contracts/src/index";
import {
  RECENT_AUTH_MAX_MS,
  RECENT_AUTH_WINDOW_MS,
} from "../../../../packages/contracts/src/security";
import { createLogger } from "../../../../src/worker/common/logger";
import { readTextLimited } from "../../../../src/worker/common/readText";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";
import { createToken, hashToken, readCookie } from "../session";
import type { SsoEnvironment, SsoProvider } from "./types";

const CONNECTOR = "https://service-security.internal";
const PURPOSE = "gitedge.reauth";

const startedSchema = z.object({
  requestId: z.string().min(1).max(128),
  authorizationUrl: z.string().url(),
});
// The provider preselects this duration and lets the user choose a single use or another preset instead.
const DEFAULT_RELEASE_SECONDS = 3 * 3600;
const proofSchema = z.object({
  service: z.string(),
  subject: z.string(),
  purpose: z.string(),
  verifiedAt: z.number().int().positive(),
  release: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("once") }),
    z.object({ mode: z.literal("session"), ttlSeconds: z.number().int().positive() }),
  ]),
});
const completeSchema = z
  .object({
    requestId: z.string().min(1).max(128),
    ticket: z.string().min(1).max(128),
    nonce: z.string().min(1).max(256),
  })
  .strict();

// The identity provider only sees a derived value, never the session token or its lookup hash.
async function sessionBinding(request: Request): Promise<string> {
  return hashToken(`step-up:${readCookie(request) ?? ""}`);
}

async function linkedSubject(env: SsoEnvironment, provider: SsoProvider, userId: string) {
  const row = await env.DB.prepare(
    "SELECT subject FROM auth_sso_identities WHERE user_id = ? AND provider_id = ? AND issuer = ?"
  )
    .bind(userId, provider.id, provider.issuer)
    .first<{ subject: string }>();
  return row?.subject ?? null;
}

function connector(env: SsoEnvironment, provider: SsoProvider) {
  return provider.protocol === "oidc" && provider.stepUp && env.SSO_STEP_UP
    ? { binding: env.SSO_STEP_UP, service: provider.stepUp.service }
    : null;
}

/** Opens a Passkey/TOTP verification at the identity provider for the signed-in account. */
export async function startStepUp(
  request: Request,
  env: SsoEnvironment,
  provider: SsoProvider,
  user: TrustedUser
): Promise<Response> {
  const target = connector(env, provider);
  if (!target)
    return errorResponse(404, "not_found", "This provider does not offer step-up verification.");
  const subject = await linkedSubject(env, provider, user.id);
  if (!subject)
    return errorResponse(
      409,
      "sso_identity_missing",
      "This account has no identity linked with this provider."
    );
  const nonce = createToken();
  const origin = new URL(request.url).origin;
  const response = await target.binding.fetch(`${CONNECTOR}/verifications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subject,
      purpose: PURPOSE,
      title: "Confirm a sensitive GitEdge action",
      details: [],
      keyContexts: [],
      release: { mode: "session", ttlSeconds: DEFAULT_RELEASE_SECONDS, scope: "service" },
      sessionBinding: await sessionBinding(request),
      nonce,
      callbackUrl: `${origin}/reauth/complete`,
    }),
  });
  const started = response.ok ? startedSchema.safeParse(await response.json()) : null;
  if (!started?.success) {
    createLogger(env.LOG_LEVEL, { service: "sso" }).warn("sso:step-up-start-failed", {
      providerId: provider.id,
      status: response.status,
    });
    return errorResponse(502, "sso_step_up_unavailable", "Step-up verification is unavailable.");
  }
  const url = new URL(started.data.authorizationUrl);
  url.searchParams.set("display", "popup");
  return dataResponse({ requestId: started.data.requestId, nonce, url: url.toString() });
}

/** Redeems the verification ticket and marks the browser session as recently authenticated. */
export async function completeStepUp(
  request: Request,
  env: SsoEnvironment,
  provider: SsoProvider,
  user: TrustedUser
): Promise<Response> {
  const target = connector(env, provider);
  if (!target)
    return errorResponse(404, "not_found", "This provider does not offer step-up verification.");
  let input: z.infer<typeof completeSchema>;
  try {
    input = completeSchema.parse(JSON.parse((await readTextLimited(request.body, 4096)) ?? ""));
  } catch {
    return errorResponse(400, "bad_request", "Invalid step-up verification.");
  }
  const subject = await linkedSubject(env, provider, user.id);
  if (!subject)
    return errorResponse(
      409,
      "sso_identity_missing",
      "This account has no identity linked with this provider."
    );
  const response = await target.binding.fetch(`${CONNECTOR}/verifications/redeem`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      requestId: input.requestId,
      ticket: input.ticket,
      subject,
      purpose: PURPOSE,
      sessionBinding: await sessionBinding(request),
      nonce: input.nonce,
    }),
  });
  const proof = response.ok ? proofSchema.safeParse(await response.json()) : null;
  if (
    !proof?.success ||
    proof.data.service !== target.service ||
    proof.data.subject !== subject ||
    proof.data.purpose !== PURPOSE
  )
    return errorResponse(409, "sso_step_up_invalid", "The verification was not accepted.");
  const now = Date.now();
  const release = proof.data.release;
  const expiresAt =
    release.mode === "session"
      ? Math.min(proof.data.verifiedAt + release.ttlSeconds * 1000, now + RECENT_AUTH_MAX_MS)
      : now + RECENT_AUTH_WINDOW_MS;
  const updated = await env.DB.prepare(
    "UPDATE auth_sessions SET recent_auth_until = ? WHERE token_hash = ? AND user_id = ? AND expires_at > ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL) RETURNING token_hash"
  )
    .bind(expiresAt, await hashToken(readCookie(request) ?? ""), user.id, now, user.id)
    .first<{ token_hash: string }>();
  if (!updated) return errorResponse(401, "unauthorized", "The browser session has ended.");
  createLogger(env.LOG_LEVEL, { service: "sso" }).info("sso:stepped-up", {
    providerId: provider.id,
    userId: user.id,
  });
  return dataResponse({ expiresAt });
}
