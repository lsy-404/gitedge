import { z } from "zod";
import {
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
const resource = z.object({ id: z.string().min(1) });
const one = z.object({ data: resource.nullable() });
export const group = resource.extend({
  attributes: z.object({
    name: z.string(),
    isInternalGroup: z.boolean(),
    hasAccessToAllBuilds: z.boolean().optional(),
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
  appId: string
): Promise<SigningTestFlight["builds"]> {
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
        "fields[buildBetaDetails]": "internalBuildState,externalBuildState",
        "fields[betaGroups]": "name,isInternalGroup",
        "limit[betaGroups]": "50",
      }),
      buildsSchema
    )
  );
  const versions = new Map<string, string>();
  const details = new Map<
    string,
    { internalBuildState?: string | null; externalBuildState?: string | null }
  >();
  const groupsById = new Map<string, string | null>();
  for (const item of response.included ?? []) {
    if (item.type === "preReleaseVersions") versions.set(item.id, item.attributes.version);
    if (item.type === "buildBetaDetails") details.set(item.id, item.attributes);
    if (item.type === "betaGroups")
      groupsById.set(item.id, item.attributes.isInternalGroup ? item.attributes.name : null);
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
    const groups = assigned.data.flatMap((ref) => groupsById.get(ref.id) ?? []);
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
    return {
      id,
      version,
      build: attributes.version,
      processingState: attributes.processingState,
      internalState,
      externalState: detail?.externalBuildState ?? null,
      internalOnly,
      expired,
      expirationDate,
      groups,
      canPrepare,
    };
  });
}

async function prepareGroup(client: AppleConnectClient, selection: SigningTestFlightInput) {
  const matches = unwrap(
    await client.parsed(
      "GET",
      query("betaGroups", {
        "filter[app]": selection.appId,
        "filter[name]": groupName,
        "fields[betaGroups]": "name,isInternalGroup,hasAccessToAllBuilds,publicLinkEnabled",
        limit: "2",
      }),
      z.object({ data: z.array(group) })
    )
  );
  const builds = { data: [{ type: "builds", id: selection.buildId }] };
  const existing = matches.data[0];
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
  const unavailable = new ApplicationError(
    409,
    "testflight_group_unavailable",
    "Use a private internal testing group in App Store Connect."
  );
  const attrs = existing.attributes;
  if (
    matches.data.length !== 1 ||
    attrs.name !== groupName ||
    !attrs.isInternalGroup ||
    attrs.hasAccessToAllBuilds !== false ||
    attrs.publicLinkEnabled
  )
    throw unavailable;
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

export async function signingTestFlight(
  env: SigningEnv,
  ownerId: string,
  repositoryId: string,
  name: string,
  selection?: SigningTestFlightInput
): Promise<SigningTestFlight> {
  const log = createLogger(env.LOG_LEVEL, { service: "actions-testflight", repoId: repositoryId });
  try {
    const { client, appId, bundleId } = await openTestFlight(env, ownerId, repositoryId, name);
    let builds = await recentBuilds(client, appId);
    if (selection) {
      const target = builds.find((build) => build.id === selection.buildId);
      if (appId !== selection.appId || !target || !target.internalOnly || target.expired)
        throw new ApplicationError(
          409,
          "testflight_build_unavailable",
          "Refresh the TestFlight build list."
        );
      if (!target.groups.includes(groupName)) {
        if (!target.canPrepare)
          throw new ApplicationError(
            409,
            "testflight_build_unavailable",
            "The build is not ready for internal testing."
          );
        await withAppLease(env, appId, () => prepareGroup(client, selection));
        builds = await recentBuilds(client, appId);
        if (
          !builds.some(
            (build) => build.id === selection.buildId && build.groups.includes(groupName)
          )
        )
          throw new ApplicationError(
            409,
            "testflight_group_unavailable",
            "Refresh TestFlight to verify the build assignment."
          );
        log.info("testflight:internal-build-added", { profile: name, build: target.build });
      }
    }
    return SigningTestFlightSchema.parse({ appId, bundleId, builds });
  } catch (error) {
    log.warn("testflight:request-failed", {
      profile: name,
      operation: selection ? "prepare" : "list",
      code: error instanceof ApplicationError ? error.code : "unknown",
    });
    throw error;
  }
}
