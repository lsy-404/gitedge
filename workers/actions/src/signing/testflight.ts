import { z } from "zod";
import {
  SigningIosDistributionSchema,
  SigningProfileSchema,
  SigningTestFlightInputSchema,
  SigningTestFlightSchema,
  type SigningTestFlight,
  type SigningTestFlightInput,
} from "../../../../packages/contracts/src/signing";
import { createLogger } from "../../../../src/worker/common/logger";
import {
  APPLE_CONNECT_ORIGIN,
  appleConnectClient,
  type AppleConnectClient,
  type AppleConnectResult,
} from "./apple-connect";
import { ApplicationError } from "./applications";
import { readProfile, readSigningCredential, testFlightBundle } from "./services";
import type { SigningEnv } from "./types";
import { withAppLease } from "./testflight-registry";

export const groupName = "GitEdge Internal";
const portals = z.record(
  SigningIosDistributionSchema.shape.bundleId,
  z
    .strictObject({
      repositoryId: z.uuid(),
      profile: SigningProfileSchema.shape.name,
      externalGroup: z.string().min(1).max(255).optional(),
      teamAccess: z
        .strictObject({
          role: z.literal("MARKETING"),
          eligibilityUrl: z.url({ protocol: /^https$/ }),
        })
        .optional(),
    })
    .refine(({ teamAccess, externalGroup }) => !teamAccess || !externalGroup)
);
export function testFlightPortal(env: SigningEnv, bundleId: string) {
  return portals.parse(JSON.parse(env.TESTFLIGHT_PORTALS ?? "{}"))[bundleId];
}

type AssignedGroup = { id: string; name: string };
const resource = z.object({ id: z.string().min(1) });
const one = z.object({ data: resource.nullable() });
export const group = resource.extend({
  attributes: z.object({
    name: z.string(),
    isInternalGroup: z.boolean(),
    hasAccessToAllBuilds: z.boolean().nullish(),
    publicLinkEnabled: z.boolean().nullish(),
  }),
});
const buildsSchema = z.object({
  data: z
    .array(
      z.object({
        id: SigningTestFlightInputSchema.shape.buildId,
        attributes: z.object({
          version: z.string(),
          processingState: z.string(),
          buildAudienceType: z.string().nullish(),
          expired: z.boolean(),
          expirationDate: z.iso.datetime({ offset: true }).nullish(),
        }),
        relationships: z.object({
          preReleaseVersion: one,
          buildBetaDetail: one.optional(),
          betaGroups: z.object({
            data: z.array(resource),
            meta: z
              .object({
                paging: z.object({
                  total: z.number().optional(),
                  nextCursor: z.string().optional(),
                }),
              })
              .optional(),
          }),
        }),
      })
    )
    .max(5),
  included: z
    .array(
      z.discriminatedUnion("type", [
        resource.extend({
          type: z.literal("preReleaseVersions"),
          attributes: z.object({ version: z.string(), platform: z.literal("IOS") }),
        }),
        resource.extend({
          type: z.literal("buildBetaDetails"),
          attributes: z.object({
            internalBuildState: z.string().nullish(),
            externalBuildState: z.string().nullish(),
            autoNotifyEnabled: z.boolean().nullish(),
          }),
        }),
        group.extend({ type: z.literal("betaGroups") }),
      ])
    )
    .optional(),
});

export function unwrap<T>(result: AppleConnectResult<T>): T {
  if (result.ok) return result.value;
  const reason = result.detail.match(/^[A-Z][A-Z0-9_.]{2,60}(?=:)/)?.[0];
  throw new ApplicationError(
    result.code === "apple_connect_unavailable" ? 503 : 422,
    result.code,
    reason ? `App Store Connect request failed (${reason}).` : "App Store Connect request failed."
  );
}

export function query(path: string, params: Record<string, string>) {
  return `${APPLE_CONNECT_ORIGIN}/v1/${path}?${new URLSearchParams(params)}`;
}

async function recentBuilds(
  client: AppleConnectClient,
  appId: string,
  external: AssignedGroup | null,
  manageInternal: boolean
): Promise<
  (SigningTestFlight["builds"][number] & {
    internalAssignment?: AssignedGroup;
    assignedGroupIds: string[];
  })[]
> {
  const response = unwrap(
    await client.parsed(
      "GET",
      query("builds", {
        "filter[app]": appId,
        "filter[preReleaseVersion.platform]": "IOS",
        sort: "-uploadedDate",
        limit: "5",
        include: "preReleaseVersion,buildBetaDetail,betaGroups",
        "fields[builds]":
          "version,expired,expirationDate,processingState,buildAudienceType,preReleaseVersion,buildBetaDetail,betaGroups",
        "fields[preReleaseVersions]": "version,platform",
        "fields[buildBetaDetails]": "internalBuildState,externalBuildState,autoNotifyEnabled",
        "fields[betaGroups]": "name,isInternalGroup,publicLinkEnabled,hasAccessToAllBuilds",
        "limit[betaGroups]": "50",
      }),
      buildsSchema
    )
  );
  const versions = new Map<string, string>();
  const details = new Map<
    string,
    {
      internalBuildState?: string | null;
      externalBuildState?: string | null;
      autoNotifyEnabled?: boolean | null;
    }
  >();
  const groupsById = new Map<string, z.infer<typeof group>["attributes"]>();
  for (const item of response.included ?? []) {
    if (item.type === "preReleaseVersions") versions.set(item.id, item.attributes.version);
    if (item.type === "buildBetaDetails") details.set(item.id, item.attributes);
    if (item.type === "betaGroups") groupsById.set(item.id, item.attributes);
  }
  return response.data.map(({ id, attributes, relationships }) => {
    const version = versions.get(relationships.preReleaseVersion.data?.id ?? "");
    const assigned = relationships.betaGroups;
    const paging = assigned.meta?.paging;
    if (
      !version ||
      paging?.nextCursor ||
      (paging?.total !== undefined && paging.total > assigned.data.length) ||
      assigned.data.some((ref) => !groupsById.has(ref.id))
    )
      throw new ApplicationError(
        502,
        "apple_connect_response_invalid",
        "Incomplete TestFlight metadata."
      );
    const groups: string[] = [];
    let privateInternal: AssignedGroup | undefined;
    const externalAssignments: AssignedGroup[] = [];
    for (const ref of assigned.data) {
      const attrs = groupsById.get(ref.id);
      if (attrs?.isInternalGroup) {
        groups.push(attrs.name);
        if (
          attrs.name === groupName &&
          attrs.hasAccessToAllBuilds === false &&
          !attrs.publicLinkEnabled
        )
          privateInternal = { id: ref.id, name: attrs.name };
      } else if (attrs?.publicLinkEnabled === false && !attrs.hasAccessToAllBuilds)
        externalAssignments.push({ id: ref.id, name: attrs.name });
    }
    const detail = details.get(relationships.buildBetaDetail?.data?.id ?? "");
    const internalState = detail?.internalBuildState ?? null;
    const internalOnly = attributes.buildAudienceType === "INTERNAL_ONLY";
    const expirationDate = attributes.expirationDate ?? null;
    const expired =
      attributes.expired ||
      internalState === "EXPIRED" ||
      (!!expirationDate && Date.parse(expirationDate) <= Date.now());
    const canPrepare =
      internalOnly &&
      !expired &&
      attributes.processingState === "VALID" &&
      (internalState === "READY_FOR_BETA_TESTING" || internalState === "IN_BETA_TESTING") &&
      !groups.includes(groupName);
    const externalState = detail?.externalBuildState ?? null;
    const canAssociate =
      external &&
      !expired &&
      attributes.buildAudienceType === "APP_STORE_ELIGIBLE" &&
      attributes.processingState === "VALID" &&
      externalState &&
      [
        "READY_FOR_BETA_SUBMISSION",
        "WAITING_FOR_BETA_REVIEW",
        "IN_BETA_REVIEW",
        "BETA_APPROVED",
        "READY_FOR_BETA_TESTING",
        "IN_BETA_TESTING",
      ].includes(externalState);
    return {
      id,
      version,
      build: attributes.version,
      processingState: attributes.processingState,
      internalState,
      externalState,
      externalAssignments: externalAssignments.length ? externalAssignments : undefined,
      externalGroup: canAssociate
        ? {
            ...external,
            assigned: assigned.data.some((ref) => ref.id === external.id),
            autoNotify: detail?.autoNotifyEnabled ?? null,
          }
        : undefined,
      internalOnly,
      expired,
      expirationDate,
      groups,
      canPrepare,
      assignedGroupIds: assigned.data.map((item) => item.id),
      internalAssignment: manageInternal && internalOnly && !expired ? privateInternal : undefined,
    };
  });
}

async function findGroup(
  client: AppleConnectClient,
  appId: string,
  name: string,
  internal: boolean
) {
  const matches = unwrap(
    await client.parsed(
      "GET",
      query("betaGroups", {
        "filter[app]": appId,
        "filter[name]": name,
        "fields[betaGroups]": "name,isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled",
        limit: "2",
      }),
      z.object({ data: z.array(group) })
    )
  );
  const existing = matches.data[0];
  if (!existing) return null;
  const attrs = existing.attributes;
  if (
    matches.data.length !== 1 ||
    attrs.name !== name ||
    attrs.isInternalGroup !== internal ||
    attrs.publicLinkEnabled ||
    (internal ? attrs.hasAccessToAllBuilds !== false : attrs.hasAccessToAllBuilds)
  ) {
    if (!internal) return null;
    throw new ApplicationError(
      409,
      "testflight_group_unavailable",
      "Choose a private testing group in App Store Connect."
    );
  }
  return { id: existing.id, name };
}

async function prepareGroup(
  client: AppleConnectClient,
  selection: SigningTestFlightInput,
  external?: AssignedGroup
) {
  const groupId = selection.externalGroupId;
  const existing = await findGroup(client, selection.appId, external?.name ?? groupName, !external);
  if (groupId && existing?.id !== groupId)
    throw new ApplicationError(409, "testflight_group_unavailable", "Refresh the external group.");
  const builds = { data: [{ type: "builds", id: selection.buildId }] };
  if (!existing) {
    unwrap(
      await client.send("POST", `${APPLE_CONNECT_ORIGIN}/v1/betaGroups`, {
        data: {
          type: "betaGroups",
          attributes: { name: groupName, isInternalGroup: true, hasAccessToAllBuilds: false },
          relationships: { app: { data: { type: "apps", id: selection.appId } }, builds },
        },
      })
    );
    return;
  }
  const base = `${APPLE_CONNECT_ORIGIN}/v1/betaGroups/${encodeURIComponent(existing.id)}/relationships`;
  const members = unwrap(
    await client.parsed("GET", `${base}/betaTesters?limit=1`, z.object({ data: z.array(resource) }))
  );
  if (members.data.length && !selection.notifyMembers)
    throw new ApplicationError(
      409,
      "testflight_confirm_distribution",
      "Confirm distribution to the existing group members."
    );
  unwrap(await client.send("POST", `${base}/builds`, builds));
}

export async function openTestFlight(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string
) {
  const profile = await readProfile(env, ownerId, repositoryId, name);
  const bundleId = testFlightBundle(profile);
  if (!bundleId)
    throw new ApplicationError(
      404,
      "signing_profile_unavailable",
      "An approved iOS workflow profile is required."
    );
  const key = await readSigningCredential(env, ownerId, repositoryId, "apple-connect");
  if (!key)
    throw new ApplicationError(
      422,
      "apple_connect_missing",
      "Configure App Store Connect in code signing."
    );
  const client = unwrap(await appleConnectClient(key));
  const apps = unwrap(
    await client.parsed(
      "GET",
      query("apps", {
        "filter[bundleId]": bundleId,
        "fields[apps]": "bundleId",
        limit: "2",
      }),
      z.object({
        data: z.array(
          z.object({
            id: SigningTestFlightInputSchema.shape.appId,
            attributes: z.object({ bundleId: z.string() }),
          })
        ),
      })
    )
  );
  const app = apps.data[0];
  if (apps.data.length !== 1 || !app || app.attributes.bundleId !== bundleId)
    throw new ApplicationError(
      404,
      "testflight_app_missing",
      "No matching app in App Store Connect."
    );
  const appId = app.id;
  return { client, appId, bundleId, repositoryId, profile: name };
}

const present = z
  .string()
  .nullish()
  .transform((value) => !!value?.trim());
const reviewDetails = z.object({
  contactFirstName: present,
  contactLastName: present,
  contactPhone: present,
  contactEmail: present,
  demoAccountRequired: z.boolean().nullish(),
  demoAccountName: present,
});
const appInfo = z.object({ description: present, feedbackEmail: present });
const buildInfo = z.object({ whatsNew: present });

async function reviewReadiness(client: AppleConnectClient, appId: string, buildId: string) {
  const [contact, app, build] = await Promise.all([
    client.parsed(
      "GET",
      query(`apps/${appId}/betaAppReviewDetail`, {
        "fields[betaAppReviewDetails]": Object.keys(reviewDetails.shape).join(","),
      }),
      z.object({ data: z.object({ attributes: reviewDetails }).nullable() })
    ),
    client.parsed(
      "GET",
      query(`apps/${appId}/betaAppLocalizations`, {
        "fields[betaAppLocalizations]": "description,feedbackEmail",
        limit: "200",
      }),
      z.object({ data: z.array(z.object({ attributes: appInfo })) })
    ),
    client.parsed(
      "GET",
      query(`builds/${buildId}/betaBuildLocalizations`, {
        "fields[betaBuildLocalizations]": "whatsNew",
        limit: "200",
      }),
      z.object({ data: z.array(z.object({ attributes: buildInfo })) })
    ),
  ]);
  const info = unwrap(contact).data?.attributes;
  return {
    contact: !!(
      info?.contactFirstName &&
      info.contactLastName &&
      info.contactPhone &&
      info.contactEmail
    ),
    account: !!(info?.demoAccountRequired && info.demoAccountName),
    details: unwrap(app).data.some(
      ({ attributes }) => attributes.description && attributes.feedbackEmail
    ),
    notes: unwrap(build).data.some(({ attributes }) => attributes.whatsNew),
  };
}

export async function signingTestFlight(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string,
  selection: SigningTestFlightInput | undefined,
  reviewBuildId: string | null
): Promise<SigningTestFlight> {
  const log = createLogger(env.LOG_LEVEL, { service: "actions-testflight", repoId: repositoryId });
  try {
    const { client, appId, bundleId } = await openTestFlight(env, ownerId, repositoryId, name);
    const portal = testFlightPortal(env, bundleId);
    const managed = portal?.repositoryId === repositoryId && portal.profile === name;
    const external =
      managed && portal.externalGroup
        ? await findGroup(client, appId, portal.externalGroup, false)
        : null;
    const readBuilds = () => recentBuilds(client, appId, external, managed && !!portal.teamAccess);
    let builds = await readBuilds();
    if (reviewBuildId) {
      const target = builds.find((build) => build.id === reviewBuildId);
      if (!target?.externalGroup?.assigned || target.externalState !== "READY_FOR_BETA_SUBMISSION")
        throw new ApplicationError(
          409,
          "testflight_build_unavailable",
          "Refresh the external build list."
        );
      target.externalGroup.review = await reviewReadiness(client, appId, target.id);
    }
    if (selection && (selection.removeExternalGroupId || selection.removeInternal)) {
      const internal = selection.removeInternal === true;
      const target = builds.find((build) => build.id === selection.buildId);
      const assignment = internal
        ? target?.internalAssignment
        : target?.externalAssignments?.find((item) => item.id === selection.removeExternalGroupId);
      if (selection.appId !== appId || !target || !assignment)
        throw new ApplicationError(
          409,
          "testflight_group_unavailable",
          "Refresh the build assignments."
        );
      builds = await withAppLease(env, appId, async () => {
        const current = await findGroup(client, appId, assignment.name, internal);
        if (current?.id !== assignment.id)
          throw new ApplicationError(
            409,
            "testflight_group_unavailable",
            "Refresh the testing group."
          );
        unwrap(
          await client.send(
            "DELETE",
            `${APPLE_CONNECT_ORIGIN}/v1/betaGroups/${encodeURIComponent(assignment.id)}/relationships/builds`,
            { data: [{ type: "builds", id: target.id }] }
          )
        );
        const unconfirmed = new ApplicationError(
          409,
          "testflight_removal_unconfirmed",
          "Refresh TestFlight to verify the build removal."
        );
        const updated = await readBuilds().catch(() => {
          throw unconfirmed;
        });
        const build = updated.find((item) => item.id === target.id);
        if (!build || build.assignedGroupIds.includes(assignment.id)) throw unconfirmed;
        return updated;
      });
      log.info(
        internal ? "testflight:internal-build-removed" : "testflight:external-build-removed",
        {
          profile: name,
          build: target.build,
          groupId: assignment.id,
        }
      );
    } else if (selection) {
      const target = builds.find((build) => build.id === selection.buildId);
      const groupId = selection.externalGroupId;
      const assigned = (build: SigningTestFlight["builds"][number]) =>
        groupId
          ? build.externalGroup?.id === groupId && build.externalGroup.assigned
          : build.groups.includes(groupName);
      if (
        appId !== selection.appId ||
        !target ||
        target.expired ||
        (groupId ? target.externalGroup?.id !== groupId : !target.internalOnly)
      )
        throw new ApplicationError(
          409,
          "testflight_build_unavailable",
          "Refresh the TestFlight build list."
        );
      if (!assigned(target)) {
        if (!groupId && !target.canPrepare)
          throw new ApplicationError(
            409,
            "testflight_build_unavailable",
            "The build is not ready for internal testing."
          );
        await withAppLease(env, appId, () =>
          prepareGroup(client, selection, groupId ? target.externalGroup : undefined)
        );
        builds = await readBuilds();
        if (!builds.some((build) => build.id === selection.buildId && assigned(build)))
          throw new ApplicationError(
            409,
            "testflight_group_unavailable",
            "Refresh TestFlight to verify the build assignment."
          );
        log.info(groupId ? "testflight:external-build-added" : "testflight:internal-build-added", {
          profile: name,
          build: target.build,
        });
      }
    }
    return SigningTestFlightSchema.parse({
      appId,
      bundleId,
      builds: builds.map(({ internalAssignment, assignedGroupIds, ...build }) =>
        internalAssignment ? { ...build, canRemoveInternal: true } : build
      ),
    });
  } catch (error) {
    log.warn("testflight:request-failed", {
      profile: name,
      operation:
        selection?.removeInternal || selection?.removeExternalGroupId
          ? "remove"
          : selection
            ? "prepare"
            : "list",
      code: error instanceof ApplicationError ? error.code : "unknown",
    });
    throw error;
  }
}
