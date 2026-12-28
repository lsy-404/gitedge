import { z } from "zod";
import type {
  SigningTesterGroup,
  SigningTesters,
} from "../../../../packages/contracts/src/signing";
import { createLogger } from "../../../../src/worker/common/logger";
import { ApplicationError } from "./applications";
import { APPLE_CONNECT_ORIGIN, type AppleConnectClient } from "./apple-connect";
import { group, groupName, openTestFlight, query, unwrap } from "./testflight";
import type { SigningEnv } from "./types";
import type { TestFlightTarget } from "./testflight-registry";

export interface TestFlightApp {
  client: AppleConnectClient;
  repositoryId: string;
  profile: string;
  appId: string;
  bundleId: string;
}
export type GroupAccess = TestFlightApp & { groupId: string; internal: boolean };
type Tester = SigningTesters["testers"][number];

const appleTester = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,128}$/),
    attributes: z.object({ email: z.string().nullish(), state: z.string().nullish() }).optional(),
  })
  .transform(({ id, attributes }): Tester => ({
    id,
    email: attributes?.email ?? null,
    state: attributes?.state ?? "UNKNOWN",
  }));

export const unavailableGroup = () =>
  new ApplicationError(
    409,
    "testflight_group_unavailable",
    "Choose an available private testing group."
  );
export const alreadyMember = () =>
  new ApplicationError(409, "testflight_already_member", "This address already has access.");
export const pendingInvitation = () =>
  new ApplicationError(503, "testflight_pending", "Check this invitation again before retrying.");

export async function openBoundApp(
  env: SigningEnv,
  scope: Pick<TestFlightTarget, "repositoryId" | "profile" | "bundleId">
): Promise<TestFlightApp> {
  const owner = await env.DB.prepare(
    `SELECT r.created_by AS ownerId FROM repositories r
    JOIN namespaces n ON n.id=r.namespace_id AND n.created_by=r.created_by
    JOIN users u ON u.id=r.created_by
    WHERE r.id=? AND r.system_kind='account_runner' AND r.visibility='private'
    AND n.kind='personal' AND r.deleted_at IS NULL AND r.archived=0
    AND r.actions_enabled=1 AND r.actions_runner_enabled=1 AND u.disabled_at IS NULL LIMIT 1`
  )
    .bind(scope.repositoryId)
    .first<{ ownerId: string }>();
  if (!owner) throw unavailableGroup();
  const app = await openTestFlight(env, owner.ownerId, scope.repositoryId, scope.profile);
  if (app.bundleId !== scope.bundleId) throw unavailableGroup();
  return app;
}

async function appGroups(app: TestFlightApp) {
  const result = unwrap(
    await app.client.list(
      `/v1/apps/${app.appId}/betaGroups`,
      {
        "fields[betaGroups]": "name,isInternalGroup,publicLinkEnabled,hasAccessToAllBuilds",
        limit: "200",
      },
      group,
      200
    )
  );
  return result;
}

export async function privateGroups(app: TestFlightApp) {
  const result = await appGroups(app);
  const groups = result.items
    .filter((item) => !item.attributes.publicLinkEnabled)
    .map((item) => ({
      id: item.id,
      name: item.attributes.name,
      internal: item.attributes.isInternalGroup,
      allBuilds: item.attributes.hasAccessToAllBuilds,
    }));
  return { groups, truncated: result.truncated };
}

export function selectGroup(
  app: TestFlightApp,
  selected: SigningTesterGroup | undefined
): GroupAccess {
  if (!selected) throw unavailableGroup();
  return { ...app, groupId: selected.id, internal: selected.internal };
}

export async function boundGroup(
  app: TestFlightApp,
  expected?: TestFlightTarget
): Promise<GroupAccess> {
  const { groups } = await privateGroups(app);
  if (expected) {
    if (app.appId !== expected.appId) throw unavailableGroup();
    return selectGroup(
      app,
      groups.find((row) => row.id === expected.groupId)
    );
  }
  const internal = groups.filter(
    (row) => row.internal && row.name === groupName && row.allBuilds === false
  );
  return selectGroup(app, internal.length === 1 ? internal[0] : undefined);
}

export async function externalGroup(app: TestFlightApp, name: string): Promise<GroupAccess> {
  const { items, truncated } = await appGroups(app);
  if (truncated) throw unavailableGroup();
  const matches = items.filter((row) => row.attributes.name === name);
  if (matches.length > 1) throw unavailableGroup();
  const match =
    matches[0] ??
    unwrap(
      await app.client.parsed(
        "POST",
        `${APPLE_CONNECT_ORIGIN}/v1/betaGroups`,
        z.object({ data: group }),
        {
          data: {
            type: "betaGroups",
            attributes: { name, isInternalGroup: false, publicLinkEnabled: false },
            relationships: { app: { data: { type: "apps", id: app.appId } } },
          },
        }
      )
    ).data;
  if (
    match.attributes.name !== name ||
    match.attributes.isInternalGroup ||
    match.attributes.publicLinkEnabled ||
    match.attributes.hasAccessToAllBuilds
  )
    throw unavailableGroup();
  return { ...app, groupId: match.id, internal: false };
}

export async function originalGroup(
  app: TestFlightApp,
  groupId: string
): Promise<GroupAccess | null> {
  const { items, truncated } = await appGroups(app);
  const original = items.find((item) => item.id === groupId);
  if (!original && !truncated) return null;
  if (!original || original.attributes.publicLinkEnabled) throw unavailableGroup();
  return { ...app, groupId, internal: original.attributes.isInternalGroup };
}

type InvitationPolicy = { automatic: boolean };
const buildDetails = z.object({
  included: z
    .array(
      z.object({
        type: z.literal("buildBetaDetails"),
        attributes: z.object({
          internalBuildState: z.string().nullish(),
          externalBuildState: z.string().nullish(),
          autoNotifyEnabled: z.boolean().nullish(),
        }),
      })
    )
    .optional(),
});

export async function invitationPolicy(access: GroupAccess): Promise<InvitationPolicy | null> {
  const params: Record<string, string> = {
    "filter[app]": access.appId,
    "filter[betaGroups]": access.groupId,
    "filter[preReleaseVersion.platform]": "IOS",
    "filter[expired]": "false",
    "filter[processingState]": "VALID",
    sort: "-uploadedDate",
    limit: "200",
    include: "buildBetaDetail",
    "fields[builds]": "buildBetaDetail",
    "fields[buildBetaDetails]": "internalBuildState,externalBuildState,autoNotifyEnabled",
  };
  if (!access.internal) params["filter[buildAudienceType]"] = "APP_STORE_ELIGIBLE";
  const response = unwrap(await access.client.parsed("GET", query("builds", params), buildDetails));
  const ready = response.included?.find(({ attributes }) => {
    const state = access.internal ? attributes.internalBuildState : attributes.externalBuildState;
    return (
      state === "READY_FOR_BETA_TESTING" ||
      state === "IN_BETA_TESTING" ||
      (!access.internal && state === "BETA_APPROVED")
    );
  });
  return ready ? { automatic: ready.attributes.autoNotifyEnabled !== false } : null;
}

export async function requireInvitation(access: GroupAccess): Promise<InvitationPolicy> {
  const policy = await invitationPolicy(access);
  if (!policy)
    throw new ApplicationError(
      409,
      "testflight_build_unavailable",
      "The group has no iOS build available for testing."
    );
  return policy;
}

export function scopeOf(access: GroupAccess): TestFlightTarget {
  const { repositoryId, profile, appId, bundleId, groupId } = access;
  return { repositoryId, profile, appId, bundleId, groupId };
}

export async function listMembers(access: GroupAccess) {
  return unwrap(
    await access.client.list(
      `/v1/betaGroups/${encodeURIComponent(access.groupId)}/betaTesters`,
      {
        "fields[betaTesters]": "email,state",
        limit: "200",
      },
      appleTester,
      1000
    )
  );
}

export async function member(
  access: GroupAccess,
  selector: { email: string } | { id: string }
): Promise<Tester | null> {
  const params: Record<string, string> = {
    "fields[betaTesters]": "email,state",
    "filter[betaGroups]": access.groupId,
    limit: "2",
  };
  if ("email" in selector) params["filter[email]"] = selector.email;
  else params["filter[id]"] = selector.id;
  const { items, truncated } = unwrap(
    await access.client.list("/v1/betaTesters", params, appleTester, 2)
  );
  if (truncated || items.length > 1) throw unavailableGroup();
  const tester = items[0];
  if (
    tester &&
    ("email" in selector
      ? tester.email?.toLowerCase() !== selector.email
      : tester.id !== selector.id)
  )
    throw unavailableGroup();
  return tester ?? null;
}

function testerPath(access: GroupAccess) {
  return `${APPLE_CONNECT_ORIGIN}/v1/betaGroups/${encodeURIComponent(access.groupId)}/relationships/betaTesters`;
}

const testerRef = (id: string) => ({ type: "betaTesters", id });

export async function removeMember(access: GroupAccess, id: string) {
  unwrap(await access.client.send("DELETE", testerPath(access), { data: [testerRef(id)] }));
}

export async function resend(access: GroupAccess, tester: Tester) {
  if (!tester.email || !["INVITED", "NOT_INVITED"].includes(tester.state))
    throw new ApplicationError(
      409,
      "testflight_not_invitable",
      "Only pending email invitations can be sent again."
    );
  unwrap(
    await access.client.send("POST", `${APPLE_CONNECT_ORIGIN}/v1/betaTesterInvitations`, {
      data: {
        type: "betaTesterInvitations",
        relationships: {
          app: { data: { type: "apps", id: access.appId } },
          betaTester: { data: testerRef(tester.id) },
        },
      },
    })
  );
}

export async function notifyMember(
  access: GroupAccess,
  policy: InvitationPolicy,
  id: string
): Promise<void> {
  if (policy.automatic) return;
  try {
    const tester = await member(access, { id });
    if (!tester || !["INVITED", "ACCEPTED", "INSTALLED", "NOT_INVITED"].includes(tester.state))
      throw pendingInvitation();
    if (tester.state === "NOT_INVITED") await resend(access, tester);
  } catch {
    throw pendingInvitation();
  }
}

export async function addMember(access: GroupAccess, email: string): Promise<string> {
  const existing = unwrap(
    await access.client.list(
      "/v1/betaTesters",
      {
        ...(access.internal ? { "filter[apps]": access.appId } : {}),
        "filter[email]": email,
        "fields[betaTesters]": "email",
        limit: "2",
      },
      appleTester,
      2
    )
  );
  const tester = existing.items[0];
  if (
    existing.truncated ||
    existing.items.length > 1 ||
    (tester && tester.email?.toLowerCase() !== email)
  )
    throw unavailableGroup();
  const betaGroups = { data: [{ type: "betaGroups", id: access.groupId }] };
  const result = tester
    ? await access.client.send(
        "POST",
        `${APPLE_CONNECT_ORIGIN}/v1/betaTesters/${encodeURIComponent(tester.id)}/relationships/betaGroups`,
        betaGroups
      )
    : await access.client.send("POST", `${APPLE_CONNECT_ORIGIN}/v1/betaTesters`, {
        data: {
          type: "betaTesters",
          attributes: { email },
          relationships: { betaGroups },
        },
      });
  if (!result.ok) {
    if (result.code === "apple_connect_rejected") {
      createLogger(undefined, { service: "actions-testflight", repoId: access.repositoryId }).warn(
        "testflight:tester-rejected",
        {
          operation: tester ? "link" : "create",
          internal: access.internal,
          code: result.detail.match(/^[A-Z][A-Z0-9_.]{1,79}(?=:|$)/)?.[0] ?? "unknown",
        }
      );
      throw new ApplicationError(
        422,
        "testflight_not_eligible",
        "Apple did not accept this tester for this group."
      );
    }
    if (
      result.code === "apple_connect_unavailable" ||
      result.code === "apple_connect_response_invalid"
    )
      throw pendingInvitation();
  }
  const value = unwrap(result);
  if (tester) return tester.id;
  const created = z.object({ data: appleTester }).safeParse(value);
  if (
    !created.success ||
    (created.data.data.email && created.data.data.email.toLowerCase() !== email)
  )
    throw pendingInvitation();
  return created.data.data.id;
}
