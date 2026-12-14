import { rememberBrowserLogin } from "../browser-accounts";
import type { SsoProviderSummary, TrustedUser } from "../../../../packages/contracts/src/index";
import { RECENT_AUTH_WINDOW_MS } from "../../../../packages/contracts/src/security";
import { createLogger } from "../../../../src/worker/common/logger";
import { readTextLimited } from "../../../../src/worker/common/readText";
import { createToken, hashToken, issueSession, createSessionCookie, readCookie } from "../session";
import { ssoProviders, ssoSecrets } from "./config";
import { completeStepUp, startStepUp } from "./step-up";
import {
  findSsoIdentity,
  listSsoIdentities,
  resolveSsoIdentity,
  unlinkSsoIdentity,
} from "./identities";
import { startOidc, completeOidc, startOidcLogout } from "./oidc";
import {
  startSaml,
  completeSaml,
  samlMetadata,
  startSamlLogout,
  completeSamlLogout,
  completeSamlLogoutNotification,
} from "./saml";
import type { SsoEnvironment, SsoIdentityClaims, SsoProvider, SsoProviderSecrets } from "./types";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";

const FLOW_COOKIE = "gitedge_sso";
const FLOW_SECONDS = 600;
const REAUTH_MAX_AGE_SECONDS = 300;
interface SsoRequestRow {
  intent: "login" | "link" | "logout" | "reauth";
  user_id: string | null;
  session_hash: string | null;
  return_to: string;
  callback_url: string;
  payload: string;
}
async function persistFlow(
  env: SsoEnvironment,
  provider: SsoProvider,
  state: string,
  proof: string,
  flow: SsoRequestRow
): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM auth_sso_requests WHERE expires_at <= ?").bind(now),
    env.DB.prepare(
      "INSERT INTO auth_sso_requests (state_hash, provider_id, issuer, browser_hash, intent, user_id, session_hash, return_to, callback_url, payload, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(
      await hashToken(state),
      provider.id,
      provider.issuer,
      await hashToken(proof),
      flow.intent,
      flow.user_id,
      flow.session_hash,
      flow.return_to,
      flow.callback_url,
      flow.payload,
      now,
      now + FLOW_SECONDS * 1000
    ),
  ]);
}
function flowCookie(value: string, age = FLOW_SECONDS): string {
  // SAML POST callbacks need the browser proof on cross-site navigations.
  return `${FLOW_COOKIE}=${value}; Path=/api/auth/sso; Secure; HttpOnly; SameSite=None; Max-Age=${age}`;
}
function browserProof(request: Request): string {
  const entry = request.headers
    .get("Cookie")
    ?.split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${FLOW_COOKIE}=`));
  return entry?.slice(FLOW_COOKIE.length + 1) ?? "";
}
function safeReturnTo(value: string, origin: string): boolean {
  return (
    value.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\") &&
    !/[\u0000-\u001f]/.test(value) &&
    new URL(value, origin).origin === origin
  );
}
function callbackUrl(request: Request, provider: SsoProvider): string {
  return new URL(`/api/auth/sso/${provider.id}/callback`, request.url).toString();
}
function redirect(returnTo: string, errorCode?: string): Response {
  const target = new URL(returnTo, "https://gitedge.invalid");
  if (errorCode) target.searchParams.set("error", `sso_${errorCode}`);
  const headers = new Headers({
    Location: `${target.pathname}${target.search}`,
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", flowCookie("", 0));
  return new Response(null, { status: 303, headers });
}
function validClaims(claims: SsoIdentityClaims): boolean {
  return Boolean(
    claims.subject &&
    claims.subject.length <= 1024 &&
    claims.displayName.length <= 512 &&
    (!claims.preferredUsername || claims.preferredUsername.length <= 256) &&
    (!claims.email || claims.email.length <= 320) &&
    (!claims.sessionIndex || claims.sessionIndex.length <= 1024) &&
    (!claims.nameIdFormat || claims.nameIdFormat.length <= 1024)
  );
}
async function finishLogin(
  env: SsoEnvironment,
  provider: SsoProvider,
  flow: SsoRequestRow,
  claims: SsoIdentityClaims,
  request: Request
): Promise<Response> {
  if (!validClaims(claims)) return redirect(flow.return_to, "invalid_response");
  if (flow.intent === "reauth") return finishReauth(env, provider, flow, claims);
  let linkUser: TrustedUser | null = null;
  if (flow.intent === "link") {
    linkUser = await env.DB.prepare(
      "SELECT u.id, u.identifier, u.group_key AS groupKey FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.user_id = ? AND s.expires_at > ? AND u.disabled_at IS NULL"
    )
      .bind(flow.session_hash, flow.user_id, Date.now())
      .first<TrustedUser>();
    if (!linkUser) return redirect(flow.return_to, "expired");
  }
  const resolved = await resolveSsoIdentity(env, provider, claims, linkUser);
  if (!resolved.ok) return redirect(flow.return_to, resolved.reason);
  const response = redirect(flow.return_to);
  if (flow.intent === "link") {
    const target = new URL(flow.return_to, "https://gitedge.invalid");
    target.searchParams.set("sso", "linked");
    response.headers.set("Location", `${target.pathname}${target.search}`);
  } else {
    const token = await issueSession(env, resolved.identity.userId);
    if (!token) return redirect(flow.return_to, "account_disabled");
    await env.DB.prepare(
      "INSERT INTO auth_sso_sessions (token_hash, identity_id, session_index) VALUES (?, ?, ?)"
    )
      .bind(await hashToken(token), resolved.identity.id, claims.sessionIndex ?? null)
      .run();
    return rememberBrowserLogin(request, env, resolved.identity.userId, token, response);
  }
  createLogger(env.LOG_LEVEL, { service: "sso" }).info("sso:authenticated", {
    providerId: provider.id,
    protocol: provider.protocol,
    userId: resolved.identity.userId,
    intent: flow.intent,
  });
  return response;
}

async function finishReauth(
  env: SsoEnvironment,
  provider: SsoProvider,
  flow: SsoRequestRow,
  claims: SsoIdentityClaims
): Promise<Response> {
  const identity = await findSsoIdentity(env, provider, claims.subject);
  if (!identity || identity.userId !== flow.user_id)
    return redirect(flow.return_to, "reauth_mismatch");
  const now = Date.now();
  const updated = await env.DB.prepare(
    "UPDATE auth_sessions SET recent_auth_until = ? WHERE token_hash = ? AND user_id = ? AND expires_at > ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND disabled_at IS NULL) RETURNING token_hash"
  )
    .bind(now + RECENT_AUTH_WINDOW_MS, flow.session_hash, flow.user_id, now, flow.user_id)
    .first<{ token_hash: string }>();
  if (!updated) return redirect(flow.return_to, "expired");
  createLogger(env.LOG_LEVEL, { service: "sso" }).info("sso:reauthenticated", {
    providerId: provider.id,
    protocol: provider.protocol,
    userId: identity.userId,
  });
  const response = redirect(flow.return_to);
  const target = new URL(flow.return_to, "https://gitedge.invalid");
  target.searchParams.set("reauth", "confirmed");
  response.headers.set("Location", `${target.pathname}${target.search}`);
  return response;
}

async function handleSsoRequest(
  request: Request,
  env: SsoEnvironment,
  user: TrustedUser | null
): Promise<Response> {
  const logger = createLogger(env.LOG_LEVEL, { service: "sso" });
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  let providers: SsoProvider[];
  try {
    providers = ssoProviders(env);
  } catch {
    logger.error("sso:configuration-invalid", {});
    return errorResponse(503, "sso_configuration", "SSO provider configuration is unavailable.");
  }
  if (parts[1] === "providers" && parts.length === 2 && request.method === "GET") {
    const summaries: SsoProviderSummary[] = providers.map((provider) => ({
      id: provider.id,
      label: provider.label,
      protocol: provider.protocol,
      ...(provider.protocol === "saml"
        ? { metadataUrl: new URL(`/api/auth/sso/${provider.id}/metadata`, url).toString() }
        : {}),
    }));
    return dataResponse(summaries);
  }
  if (parts[1] === "identities") {
    if (!user || user.agentSession || request.headers.has("Authorization"))
      return errorResponse(401, "unauthorized", "A human account session is required.");
    if (request.method === "GET" && parts.length === 2)
      return dataResponse(await listSsoIdentities(env, user, providers));
    if (request.method === "DELETE" && parts.length === 3) {
      if (request.headers.get("Origin") !== url.origin)
        return errorResponse(403, "forbidden", "Same-origin account management is required.");
      if (!(await unlinkSsoIdentity(env, user, parts[2], providers)))
        return errorResponse(
          409,
          "last_login_method",
          "Identity was not found or is the account's last login method."
        );
      logger.info("sso:identity-unlinked", { userId: user.id, identityId: parts[2] });
      return dataResponse({ unlinked: true });
    }
    return errorResponse(405, "method_not_allowed", "Method is not allowed.");
  }
  const provider = providers.find((candidate) => candidate.id === parts[1]);
  if (!provider || parts.length !== 3)
    return errorResponse(404, "not_found", "SSO provider was not found.");
  let secrets: SsoProviderSecrets;
  try {
    secrets = ssoSecrets(env, provider);
  } catch {
    return errorResponse(503, "sso_configuration", "SSO provider credentials are unavailable.");
  }
  if ((parts[2] === "step-up" || parts[2] === "step-up-complete") && request.method === "POST") {
    if (!user || user.agentSession || request.headers.has("Authorization"))
      return errorResponse(401, "unauthorized", "A human account session is required.");
    if (request.headers.get("Origin") !== url.origin)
      return errorResponse(403, "forbidden", "Same-origin account management is required.");
    return parts[2] === "step-up"
      ? startStepUp(request, env, provider, user)
      : completeStepUp(request, env, provider, user);
  }
  if (parts[2] === "metadata" && request.method === "GET" && provider.protocol === "saml") {
    return new Response(samlMetadata(provider, secrets, callbackUrl(request, provider)), {
      headers: { "Content-Type": "application/samlmetadata+xml", "Cache-Control": "no-store" },
    });
  }
  if (
    (parts[2] === "start" && request.method === "GET") ||
    ((parts[2] === "link" || parts[2] === "reauth") && request.method === "POST")
  ) {
    const intent = parts[2] === "start" ? "login" : parts[2];
    const accountFlow = intent !== "login";
    if (accountFlow && (!user || user.agentSession || request.headers.has("Authorization")))
      return errorResponse(401, "unauthorized", "A human account session is required.");
    if (accountFlow && request.headers.get("Origin") !== url.origin)
      return errorResponse(403, "forbidden", "Same-origin account management is required.");
    let returnTo =
      url.searchParams.get("returnTo") ?? (accountFlow ? "/settings/account" : "/dashboard");
    if (accountFlow) {
      const text = await readTextLimited(request.body, 4096);
      if (text === null)
        return errorResponse(413, "bad_request", "Account-link request exceeded the size limit.");
      try {
        const input: unknown = JSON.parse(text ?? "null");
        if (
          input &&
          typeof input === "object" &&
          "returnTo" in input &&
          typeof input.returnTo === "string"
        )
          returnTo = input.returnTo;
      } catch {
        return errorResponse(400, "bad_request", "Invalid account-link request.");
      }
    }
    if (!safeReturnTo(returnTo, url.origin))
      return errorResponse(400, "bad_request", "The return path must stay on this site.");
    if (
      intent === "reauth" &&
      !(await env.DB.prepare(
        "SELECT 1 AS linked FROM auth_sso_identities WHERE user_id = ? AND provider_id = ? AND issuer = ?"
      )
        .bind(user?.id ?? null, provider.id, provider.issuer)
        .first())
    )
      return errorResponse(
        409,
        "sso_identity_missing",
        "This account has no identity linked with this provider."
      );
    const state = createToken();
    const proof = createToken();
    const callback = callbackUrl(request, provider);
    try {
      const authorization =
        provider.protocol === "oidc"
          ? await startOidc(
              provider,
              secrets,
              callback,
              state,
              intent === "reauth"
                ? "login"
                : !accountFlow && url.searchParams.get("prompt") === "select_account"
                  ? "select_account"
                  : undefined
            )
          : await startSaml(provider, secrets, callback, state, intent === "reauth");
      await persistFlow(env, provider, state, proof, {
        intent,
        user_id: accountFlow ? (user?.id ?? null) : null,
        session_hash: accountFlow ? await hashToken(readCookie(request) ?? "") : null,
        return_to: returnTo,
        callback_url: callback,
        payload: authorization.payload,
      });
      logger.info("sso:started", { providerId: provider.id, protocol: provider.protocol, intent });
      const response = accountFlow
        ? dataResponse({ url: authorization.url })
        : new Response(null, {
            status: 302,
            headers: { Location: authorization.url, "Cache-Control": "no-store" },
          });
      response.headers.append("Set-Cookie", flowCookie(proof));
      return response;
    } catch {
      logger.warn("sso:start-failed", { providerId: provider.id });
      return errorResponse(
        502,
        "sso_configuration",
        "The identity provider could not start authentication."
      );
    }
  }
  if (parts[2] === "logout" && request.method === "POST") {
    if (!user || user.agentSession || request.headers.has("Authorization"))
      return errorResponse(401, "unauthorized", "A human account session is required.");
    if (request.headers.get("Origin") !== url.origin)
      return errorResponse(403, "forbidden", "Same-origin account management is required.");
    const text = await readTextLimited(request.body, 4096);
    let input: unknown;
    try {
      input = JSON.parse(text ?? "null");
    } catch {
      return errorResponse(400, "bad_request", "Invalid logout request.");
    }
    if (
      !input ||
      typeof input !== "object" ||
      !("identityId" in input) ||
      typeof input.identityId !== "string"
    )
      return errorResponse(400, "bad_request", "Select a linked identity to sign out.");
    const identity = await env.DB.prepare(
      "SELECT subject, display_name AS displayName, COALESCE(session_index, '') AS sessionIndex, COALESCE(name_id_format, '') AS nameIdFormat FROM auth_sso_identities WHERE id = ? AND user_id = ? AND provider_id = ? AND issuer = ?"
    )
      .bind(input.identityId, user.id, provider.id, provider.issuer)
      .first<
        Pick<SsoIdentityClaims, "subject" | "displayName" | "sessionIndex" | "nameIdFormat">
      >();
    if (!identity) return errorResponse(404, "not_found", "Linked identity was not found.");
    const token = readCookie(request);
    if (token)
      await env.DB.prepare("DELETE FROM auth_sessions WHERE token_hash = ?")
        .bind(await hashToken(token))
        .run();
    const state = createToken(),
      proof = createToken();
    const logoutCallback = new URL(`/api/auth/sso/${provider.id}/logout-callback`, url).toString();
    let target: string | null = null;
    let payload = "{}";
    let providerError = false;
    try {
      if (provider.protocol === "oidc")
        target = await startOidcLogout(provider, secrets, logoutCallback, state);
      else if (provider.logoutUrl) {
        const authorization = await startSamlLogout(
          provider,
          secrets,
          callbackUrl(request, provider),
          logoutCallback,
          { ...identity, emailVerified: false },
          state
        );
        target = authorization.url;
        payload = authorization.payload;
      }
      if (target)
        await persistFlow(env, provider, state, proof, {
          intent: "logout",
          user_id: user.id,
          session_hash: null,
          return_to: "/login",
          callback_url: logoutCallback,
          payload,
        });
    } catch {
      providerError = true;
      target = null;
      logger.warn("sso:provider-logout-unavailable", { providerId: provider.id });
    }
    const response = dataResponse({ url: target, providerLogoutUnavailable: providerError });
    response.headers.append("Set-Cookie", createSessionCookie("", 0));
    response.headers.append(
      "Set-Cookie",
      flowCookie(target ? proof : "", target ? FLOW_SECONDS : 0)
    );
    logger.info("sso:logged-out", {
      providerId: provider.id,
      userId: user.id,
      federated: Boolean(target),
    });
    return response;
  }
  if (
    ["callback", "logout-callback"].includes(parts[2]) &&
    ["GET", "POST"].includes(request.method)
  ) {
    const body = request.method === "POST" ? await readTextLimited(request.body, 1024 * 1024) : "";
    if (body === null)
      return errorResponse(413, "bad_request", "SSO response exceeded the size limit.");
    const params = request.method === "POST" ? new URLSearchParams(body) : url.searchParams;
    if (
      provider.protocol === "saml" &&
      parts[2] === "logout-callback" &&
      params.has("SAMLRequest")
    ) {
      try {
        const endpoint = new URL(`/api/auth/sso/${provider.id}/logout-callback`, url);
        endpoint.search = url.search;
        const notification = await completeSamlLogoutNotification(
          provider,
          secrets,
          callbackUrl(request, provider),
          new URL(`/api/auth/sso/${provider.id}/logout-callback`, url).toString(),
          new Request(endpoint, {
            method: request.method,
            headers: request.headers,
            ...(request.method === "POST" ? { body } : {}),
          })
        );
        const requestHash = await hashToken(
          JSON.stringify([provider.id, provider.issuer, notification.requestId])
        );
        const nonce = createToken();
        const indexes = JSON.stringify(notification.sessionIndexes);
        const results = await env.DB.batch<Record<string, unknown>>([
          env.DB.prepare("DELETE FROM auth_sso_logout_notifications WHERE expires_at <= ?").bind(
            Date.now()
          ),
          env.DB.prepare(
            "INSERT INTO auth_sso_logout_notifications (request_hash, nonce, expires_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING request_hash"
          ).bind(requestHash, nonce, Date.now() + (FLOW_SECONDS + 60) * 1000),
          env.DB.prepare(
            "DELETE FROM auth_sessions WHERE token_hash IN (SELECT s.token_hash FROM auth_sso_sessions s JOIN auth_sso_identities i ON i.id = s.identity_id WHERE i.protocol = 'saml' AND i.provider_id = ? AND i.issuer = ? AND i.subject = ? AND (? IS NULL OR i.name_id_format = ?) AND (? = '[]' OR s.session_index IN (SELECT value FROM json_each(?)))) AND EXISTS (SELECT 1 FROM auth_sso_logout_notifications WHERE request_hash = ? AND nonce = ?) RETURNING token_hash"
          ).bind(
            provider.id,
            provider.issuer,
            notification.subject,
            notification.nameIdFormat,
            notification.nameIdFormat,
            indexes,
            indexes,
            requestHash,
            nonce
          ),
        ]);
        if (!results[1].results.length)
          return errorResponse(
            400,
            "sso_replayed",
            "Logout notification has already been processed."
          );
        const response = new Response(null, {
          status: 302,
          headers: { Location: notification.responseUrl, "Cache-Control": "no-store" },
        });
        const currentToken = readCookie(request);
        const currentHash = currentToken ? await hashToken(currentToken) : null;
        if (currentHash && results[2].results.some((row) => row.token_hash === currentHash))
          response.headers.append("Set-Cookie", createSessionCookie("", 0));
        logger.info("sso:idp-logged-out", {
          providerId: provider.id,
          sessions: results[2].results.length,
        });
        return response;
      } catch {
        logger.warn("sso:idp-logout-rejected", { providerId: provider.id });
        return errorResponse(400, "sso_invalid_logout", "Logout notification is invalid.");
      }
    }
    const state = params.get(provider.protocol === "saml" ? "RelayState" : "state");
    const proof = browserProof(request);
    if (!state || state.length > 128 || !proof || proof.length > 128)
      return errorResponse(400, "sso_expired", "Authentication state is missing or expired.");
    const flow = await env.DB.prepare(
      "DELETE FROM auth_sso_requests WHERE state_hash = ? AND provider_id = ? AND issuer = ? AND browser_hash = ? AND expires_at > ? RETURNING intent, user_id, session_hash, return_to, callback_url, payload"
    )
      .bind(
        await hashToken(state),
        provider.id,
        provider.issuer,
        await hashToken(proof),
        Date.now()
      )
      .first<SsoRequestRow>();
    if (!flow)
      return errorResponse(
        400,
        "sso_expired",
        "Authentication state is invalid, expired, or already used."
      );
    if (new URL(flow.callback_url).origin !== url.origin)
      return redirect(flow.return_to, "invalid_response");
    try {
      if (parts[2] === "logout-callback") {
        if (flow.intent !== "logout" || params.has("error"))
          return redirect("/login", "invalid_response");
        if (provider.protocol === "saml") {
          const publicUrl = new URL(flow.callback_url);
          publicUrl.search = url.search;
          const callbackRequest = new Request(publicUrl, {
            method: request.method,
            headers: request.headers,
            ...(request.method === "POST" ? { body } : {}),
          });
          await completeSamlLogout(
            provider,
            secrets,
            callbackUrl(request, provider),
            flow.callback_url,
            callbackRequest,
            flow.payload
          );
        }
        return redirect("/login");
      }
      if (flow.intent === "logout") return redirect("/login", "invalid_response");
      let claims: SsoIdentityClaims;
      if (provider.protocol === "saml") {
        const assertion = params.get("SAMLResponse");
        if (request.method !== "POST" || !assertion)
          return redirect(flow.return_to, "invalid_response");
        claims = await completeSaml(provider, secrets, flow.callback_url, assertion, flow.payload);
      } else {
        const publicUrl = new URL(flow.callback_url);
        publicUrl.search = url.search;
        const callbackRequest = new Request(publicUrl, {
          method: request.method,
          headers: request.headers,
          ...(request.method === "POST" ? { body } : {}),
        });
        claims = await completeOidc(
          provider,
          secrets,
          callbackRequest,
          flow.callback_url,
          state,
          flow.payload,
          flow.intent === "reauth" ? REAUTH_MAX_AGE_SECONDS : undefined
        );
      }
      return await finishLogin(env, provider, flow, claims, request);
    } catch {
      logger.warn("sso:callback-rejected", {
        providerId: provider.id,
        protocol: provider.protocol,
      });
      return redirect(flow.return_to, "invalid_response");
    }
  }
  return errorResponse(405, "method_not_allowed", "Method is not allowed.");
}

export async function handleSso(
  request: Request,
  env: SsoEnvironment,
  user: TrustedUser | null
): Promise<Response> {
  try {
    return await handleSsoRequest(request, env, user);
  } catch {
    createLogger(env.LOG_LEVEL, { service: "sso" }).error("sso:request-failed", {});
    return errorResponse(503, "sso_unavailable", "Single sign-on is temporarily unavailable.");
  }
}
