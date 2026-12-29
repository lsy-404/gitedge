import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import {
  SigningIosDistributionSchema,
  TestFlightEmailSchema,
} from "../../../../packages/contracts/src/signing";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";
import { createLogger } from "../../../../src/worker/common/logger";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import { ApplicationError } from "./applications";
import {
  addMember,
  alreadyMember,
  boundGroup,
  externalGroup,
  invitationPolicy,
  member,
  openBoundApp,
  pendingInvitation,
  notifyMember,
  originalGroup,
  removeMember,
  requireInvitation,
  scopeOf,
  unavailableGroup,
  type GroupAccess,
  type TestFlightApp,
} from "./testflight-apple";
import {
  withAppLease,
  busy,
  testFlightRegistry,
  type Lease,
  type TestFlightBinding,
} from "./testflight-registry";
import { testFlightPortal } from "./testflight";
import type { SigningEnv } from "./types";

const bundle = SigningIosDistributionSchema.shape.bundleId;
const account = z.object({
  subject: z.string().regex(/^[a-f0-9]{64}$/),
  tier: z.enum(["user", "full"]),
});
const change = account
  .extend({
    action: z.enum(["apply", "unbind"]),
    email: TestFlightEmailSchema,
    licenseId: z.string().min(1).max(128).optional(),
  })
  .strict();
type Change = z.infer<typeof change>;
const requestSchema = z.union([account.extend({ action: z.literal("list") }).strict(), change]);
const portalBinding = z.strictObject({
  bundleId: bundle,
  operation: z.literal("link-existing").optional(),
});
const association = z.strictObject({
  subject: account.shape.subject,
  email: TestFlightEmailSchema,
  licenseId: z.string().min(1).max(128),
});

async function apply(
  env: SigningEnv,
  access: GroupAccess,
  lease: Lease,
  input: Change,
  previous?: TestFlightBinding
) {
  const { email, subject } = input;
  if (previous?.state === "removing") throw busy();
  const registry = testFlightRegistry(env);
  const existing = await member(access, { email });
  if (existing && (!previous || (previous.testerId && previous.testerId !== existing.id)))
    throw alreadyMember();
  if (existing && previous?.state === "invited") return;
  const policy = access.internal ? await requireInvitation(access) : await invitationPolicy(access);
  if (!previous) {
    const reserved = await registry.reserve(
      lease,
      scopeOf(access),
      subject,
      email,
      input.tier === "user"
    );
    if (reserved === "limit")
      throw new ApplicationError(409, "testflight_limit", "Unbind your current Apple ID first.");
    if (reserved === "taken") throw alreadyMember();
  }
  let id: string;
  try {
    id = existing?.id ?? (await addMember(access, email));
  } catch (error) {
    if (
      error instanceof ApplicationError &&
      error.code !== "testflight_pending" &&
      (!previous || error.code === "testflight_not_eligible")
    ) {
      await registry.setBinding(lease, subject, email, null, null);
    }
    throw error;
  }
  if (!policy) {
    await registry.setBinding(lease, subject, email, "waiting", id);
    return;
  }
  if (previous?.state === "waiting") {
    await notifyMember(access, { automatic: false }, id);
  } else if (!policy.automatic) {
    await registry.setBinding(lease, subject, email, "processing", id);
    await notifyMember(access, policy, id);
  }
  await registry.setBinding(lease, subject, email, "invited", id);
}

async function confirmExternal(
  env: SigningEnv,
  app: TestFlightApp,
  subject: string,
  waiting: TestFlightBinding
) {
  if (app.appId !== waiting.appId || !waiting.testerId) throw unavailableGroup();
  const access = await originalGroup(app, waiting.groupId);
  if (!access || access.internal || !(await invitationPolicy(access))) return;
  const tester = await member(access, { id: waiting.testerId });
  if (!tester || !["INVITED", "ACCEPTED", "INSTALLED"].includes(tester.state)) return;
  const registry = testFlightRegistry(env);
  return withAppLease(env, app.appId, async (lease) => {
    const rows = await registry.bindings(app.repositoryId, app.bundleId, subject);
    const current = rows.find((row) => row.email === waiting.email);
    if (
      current?.state === "waiting" &&
      current.groupId === waiting.groupId &&
      current.testerId === tester.id
    ) {
      await registry.setBinding(lease, subject, current.email, "invited", tester.id);
      current.state = "invited";
    }
    return rows;
  });
}

async function unbind(
  env: SigningEnv,
  access: GroupAccess,
  lease: Lease,
  subject: string,
  previous: TestFlightBinding
) {
  const registry = testFlightRegistry(env);
  const { email, testerId } = previous;
  // Only an enrollment recorded for this account may grant removal rights.
  const current = await member(access, testerId ? { id: testerId } : { email });
  if (current) {
    if (!testerId || current.id !== testerId) throw pendingInvitation();
    await registry.setBinding(lease, subject, email, "removing", testerId);
    try {
      await removeMember(access, testerId);
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        ["apple_connect_rejected", "apple_connect_unauthorized"].includes(error.code)
      ) {
        await registry.setBinding(lease, subject, email, previous.state, testerId);
        throw error;
      }
      throw pendingInvitation();
    }
  }
  await registry.setBinding(lease, subject, email, null, null);
}

export class TestFlightPortal extends WorkerEntrypoint<SigningEnv> {
  async fetch(request: Request): Promise<Response> {
    const log = createLogger(this.env.LOG_LEVEL, { service: "actions-testflight-portal" });
    try {
      if (request.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
      const { bundleId, operation } = portalBinding.parse(this.ctx.props);
      const config = testFlightPortal(this.env, bundleId);
      if (!config) throw unavailableGroup();
      const registry = testFlightRegistry(this.env);
      const body = await readJsonLimited(request, 1024);
      if (operation === "link-existing") {
        const identity = association.parse(body);
        const result = await registry.changeTeam({ ...identity, bundleId, action: operation });
        if (!result.ok)
          return errorResponse(result.status, result.code, "Could not link the existing tester.");
        if (!result.handled) throw alreadyMember();
        return dataResponse({ linked: true });
      }
      const input = requestSchema.parse(body);
      const list = () => registry.bindings(config.repositoryId, bundleId, input.subject);
      if (input.action !== "list") {
        if (config.teamAccess) {
          if (input.tier !== "user") throw unavailableGroup();
          const result = await registry.changeTeam({
            bundleId,
            subject: input.subject,
            email: input.email,
            action: input.action,
            licenseId: input.licenseId,
          });
          if (!result.ok)
            return errorResponse(result.status, result.code, "Could not update team access.");
          if (result.handled) {
            const bindings = (await list()).map(({ email, state }) => ({ email, state }));
            return dataResponse({ bindings });
          }
        }
        const app = await openBoundApp(this.env, { ...config, bundleId });
        await withAppLease(this.env, app.appId, async (lease) => {
          const rows = await list();
          const previous = rows.find((row) => row.email === input.email);
          if (previous && previous.appId !== app.appId) throw unavailableGroup();
          if (input.action === "unbind") {
            if (!previous) return;
            const access = await originalGroup(app, previous.groupId);
            if (access) await unbind(this.env, access, lease, input.subject, previous);
            else await registry.setBinding(lease, input.subject, previous.email, null, null);
          } else {
            if (!previous && input.tier === "user" && rows.length)
              throw new ApplicationError(
                409,
                "testflight_limit",
                "Unbind your current Apple ID first."
              );
            if (!config.externalGroup) {
              const access = await boundGroup(app);
              if (previous && previous.groupId !== access.groupId) throw unavailableGroup();
              await apply(this.env, access, lease, input, previous);
            } else if (previous) {
              const access = await originalGroup(app, previous.groupId);
              if (!access) throw unavailableGroup();
              await apply(this.env, access, lease, input, previous);
            } else {
              let access: GroupAccess | undefined;
              try {
                access = await boundGroup(app);
                await apply(this.env, access, lease, input);
              } catch (error) {
                if (!(error instanceof ApplicationError)) throw error;
                const unavailable = !access && error.code === "testflight_group_unavailable";
                if (
                  !unavailable &&
                  !["testflight_not_eligible", "testflight_build_unavailable"].includes(error.code)
                )
                  throw error;
                const external = await externalGroup(app, config.externalGroup);
                await apply(this.env, external, lease, input);
              }
            }
          }
        });
        log.info("testflight:portal-updated", { operation: input.action, appId: app.appId });
      }
      let rows = await list();
      if (
        input.action === "list" &&
        config.externalGroup &&
        input.tier === "user" &&
        rows[0]?.state === "waiting"
      ) {
        try {
          const app = await openBoundApp(this.env, { ...config, bundleId });
          rows = (await confirmExternal(this.env, app, input.subject, rows[0])) ?? rows;
        } catch (error) {
          log.warn("testflight:status-unavailable", {
            code: error instanceof ApplicationError ? error.code : "unknown",
          });
        }
      }
      const bindings = rows.map(({ email, state }) => ({ email, state }));
      return dataResponse({ bindings });
    } catch (error) {
      log.warn("testflight:portal-failed", {
        code: error instanceof ApplicationError ? error.code : "unknown",
      });
      if (error instanceof ApplicationError)
        return errorResponse(error.status, error.code, error.detail);
      return errorResponse(
        503,
        "testflight_pending",
        "Could not confirm the current testing status."
      );
    }
  }
}
