import { z } from "zod";
import { createLogger } from "../../../../src/worker/common/logger";
import { ApplicationError } from "./applications";
import { APPLE_CONNECT_ORIGIN, type AppleConnectResult } from "./apple-connect";
import type { TestFlightApp } from "./testflight-apple";
import { pendingInvitation } from "./testflight-apple";
import { query } from "./testflight";

const root = APPLE_CONNECT_ORIGIN + "/v1/";
const id = z.string().min(1).max(128);
const scope = z.object({
  roles: z.array(z.string()),
  allAppsVisible: z.boolean().nullish(),
  provisioningAllowed: z.boolean().nullish(),
});
const invitation = z.object({
  id,
  attributes: scope.extend({ email: z.string(), expirationDate: z.string() }),
});
const user = z.object({ id, attributes: scope.extend({ username: z.string() }) });
const log = createLogger(undefined, { service: "actions-testflight-team" });
const eligible = new Set(["ACCOUNT_HOLDER", "ADMIN", "APP_MANAGER", "DEVELOPER", "MARKETING"]);

export const grantSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sending") }),
  z.object({
    kind: z.literal("pending"),
    invitationId: id,
    expiresAt: z.number().nullable(),
    missingSince: z.number().optional(),
  }),
  z.object({ kind: z.literal("existing"), userId: id }),
  z.object({ kind: z.literal("adding"), userId: id }),
  z.object({ kind: z.literal("granted"), userId: id }),
  z.object({ kind: z.literal("expired") }),
]);
export type TeamGrant = z.infer<typeof grantSchema>;

export const teamConflict = () =>
  new ApplicationError(
    409,
    "testflight_team_conflict",
    "An existing role or invitation requires administrator review."
  );
export const teamReview = () =>
  new ApplicationError(
    409,
    "testflight_team_review",
    "Check the original team member and app access before continuing."
  );
export const teamUnavailable = () =>
  new ApplicationError(503, "testflight_team_unavailable", "Team access is unavailable.");

function checked<T>(result: AppleConnectResult<T>): T {
  if (result.ok) return result.value;
  log.warn("testflight:apple-failed", {
    code: result.code,
    status: result.status,
    reason: result.detail.match(/^[A-Z][A-Z0-9_.]{1,79}(?=:|$)/)?.[0],
  });
  if (result.code === "apple_connect_unauthorized") throw teamUnavailable();
  if (result.code === "apple_connect_rejected") throw teamConflict();
  throw pendingInvitation();
}

function single<T>({ items, truncated }: { items: T[]; truncated: boolean }): T | undefined {
  if (truncated || items.length > 1) throw teamReview();
  return items[0];
}

function onlyMarketing(attrs: z.infer<typeof scope>) {
  // Apple can omit false flags, so app membership is verified through visibleApps.
  return (
    !attrs.allAppsVisible &&
    !attrs.provisioningAllowed &&
    attrs.roles.length === 1 &&
    attrs.roles[0] === "MARKETING"
  );
}

async function teamUser(app: TestFlightApp, email: string) {
  const found = single(
    checked(
      await app.client.list(
        "/v1/users",
        {
          "filter[username]": email,
          "fields[users]": "username,roles,allAppsVisible,provisioningAllowed",
          limit: "2",
        },
        user,
        2
      )
    )
  );
  if (found && found.attributes.username.toLowerCase() !== email) throw teamReview();
  return found;
}

async function teamInvite(app: TestFlightApp, email: string) {
  const found = single(
    checked(
      await app.client.list(
        "/v1/userInvitations",
        {
          "filter[email]": email,
          "fields[userInvitations]":
            "email,roles,allAppsVisible,provisioningAllowed,expirationDate",
          limit: "2",
        },
        invitation,
        2
      )
    )
  );
  if (found && found.attributes.email.toLowerCase() !== email) throw teamReview();
  return found;
}

async function appScope(app: TestFlightApp, kind: "users" | "userInvitations", resourceId: string) {
  const response = await app.client.list(
    "/v1/" + kind + "/" + encodeURIComponent(resourceId) + "/visibleApps",
    { limit: "200", "fields[apps]": "bundleId" },
    z.object({ id, type: z.literal("apps"), attributes: z.object({ bundleId: z.string() }) }),
    200
  );
  if (!response.ok && response.status === 404) throw pendingInvitation();
  const result = checked(response);
  if (result.truncated) throw teamReview();
  return {
    visible: result.items.some(
      (item) => item.id === app.appId && item.attributes.bundleId === app.bundleId
    ),
    count: result.items.length,
  };
}

function appAccess(app: TestFlightApp) {
  return { data: [{ type: "apps", id: app.appId }] };
}

function changeAccess(app: TestFlightApp, userId: string, method: "POST" | "DELETE") {
  return app.client.send(
    method,
    root + "users/" + encodeURIComponent(userId) + "/relationships/visibleApps",
    appAccess(app)
  );
}

export async function planAccess(app: TestFlightApp, email: string): Promise<TeamGrant> {
  const member = await teamUser(app, email);
  if (!member) {
    if (await teamInvite(app, email)) throw teamConflict();
    return { kind: "sending" };
  }
  if (!member.attributes.roles.some((role) => eligible.has(role))) throw teamConflict();
  if (member.attributes.allAppsVisible || (await appScope(app, "users", member.id)).visible)
    return { kind: "existing", userId: member.id };
  // App Store Connect roles apply to every visible app.
  if (!onlyMarketing(member.attributes)) throw teamConflict();
  return { kind: "adding", userId: member.id };
}

export async function inviteTeam(app: TestFlightApp, email: string): Promise<TeamGrant> {
  const { data } = checked(
    await app.client.parsed(
      "POST",
      root + "userInvitations",
      z.object({ data: z.object({ id, type: z.literal("userInvitations") }) }),
      {
        data: {
          type: "userInvitations",
          attributes: {
            email,
            firstName: "Alpha",
            lastName: "Tester",
            roles: ["MARKETING"],
            allAppsVisible: false,
            provisioningAllowed: false,
          },
          relationships: { visibleApps: appAccess(app) },
        },
      }
    )
  );
  return { kind: "pending", invitationId: data.id, expiresAt: null };
}

async function userById(app: TestFlightApp, userId: string, email: string) {
  const response = await app.client.parsed(
    "GET",
    query("users/" + encodeURIComponent(userId), {
      "fields[users]": "username,roles,allAppsVisible,provisioningAllowed",
    }),
    z.object({ data: user })
  );
  if (!response.ok && response.status === 404) return null;
  const { data } = checked(response);
  if (data.id !== userId || data.attributes.username.toLowerCase() !== email) throw teamReview();
  return data;
}

export async function resolveAccess(
  app: TestFlightApp,
  email: string,
  grant: TeamGrant,
  remove: boolean
): Promise<TeamGrant> {
  if (grant.kind === "existing" || grant.kind === "granted" || grant.kind === "expired")
    return grant;
  if (grant.kind === "adding") {
    const user = await userById(app, grant.userId, email);
    if (!user || !onlyMarketing(user.attributes)) throw teamReview();
    if ((await appScope(app, "users", user.id)).visible)
      return { kind: "granted", userId: user.id };
    if (remove) return { kind: "expired" };
    checked(await changeAccess(app, user.id, "POST"));
    return { kind: "granted", userId: user.id };
  }
  if (grant.kind === "sending") throw teamReview();
  const path = "userInvitations/" + encodeURIComponent(grant.invitationId);
  const result = await app.client.send(
    "GET",
    query(path, {
      "fields[userInvitations]": "email,roles,allAppsVisible,provisioningAllowed,expirationDate",
    })
  );
  if (result.ok || result.status !== 404) {
    const record = z.object({ data: invitation }).safeParse(checked(result));
    if (!record.success) {
      log.warn("testflight:invitation-invalid", {
        reason: record.error.issues.map((item) => item.path.join(".")).join("."),
      });
      throw pendingInvitation();
    }
    const { data: invite } = record.data;
    const expiresAt = Date.parse(invite.attributes.expirationDate);
    if (
      invite.id !== grant.invitationId ||
      !Number.isFinite(expiresAt) ||
      invite.attributes.email.toLowerCase() !== email ||
      !onlyMarketing(invite.attributes)
    )
      throw teamReview();
    if (remove || grant.expiresAt === null || Date.now() >= expiresAt) {
      const apps = await appScope(app, "userInvitations", invite.id);
      if (!apps.visible || apps.count !== 1) throw teamReview();
      log.info("testflight:invitation-verified", { operation: "MARKETING", internal: true });
    }
    if (!remove && Date.now() < expiresAt)
      return { kind: "pending", invitationId: invite.id, expiresAt };
    const deleted = await app.client.send("DELETE", root + path);
    if (deleted.ok) return { kind: "expired" };
    if (deleted.status !== 404) checked(deleted);
  }
  const accepted = await teamUser(app, email);
  if (!accepted) {
    if (!grant.missingSince && grant.expiresAt !== null && Date.now() >= grant.expiresAt)
      return { kind: "expired" };
    grant.missingSince ??= Date.now();
    if (Date.now() - grant.missingSince > 600_000) throw teamReview();
    throw pendingInvitation();
  }
  if (!onlyMarketing(accepted.attributes)) throw teamReview();
  const apps = await appScope(app, "users", accepted.id);
  if (!apps.visible || apps.count !== 1) throw teamReview();
  return { kind: "granted", userId: accepted.id };
}

export async function revokeAccess(app: TestFlightApp, email: string, grant: TeamGrant) {
  if (grant.kind === "existing" || grant.kind === "expired") return;
  if (grant.kind !== "granted") throw teamReview();
  const member = await userById(app, grant.userId, email);
  if (!member) return;
  if (member.attributes.allAppsVisible || member.attributes.provisioningAllowed) throw teamReview();
  if (!(await appScope(app, "users", member.id)).visible) return;
  checked(await changeAccess(app, member.id, "DELETE"));
  if ((await appScope(app, "users", member.id)).visible) throw pendingInvitation();
}
