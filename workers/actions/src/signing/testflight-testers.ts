import {
  SigningCodeRedemptionSchema,
  SigningTestersSchema,
  type SigningTesterAction,
  type SigningTesterResult,
  type SigningTesters,
} from "../../../../packages/contracts/src/signing";
import { dataResponse, errorResponse } from "../../../../src/worker/common/http";
import { createLogger } from "../../../../src/worker/common/logger";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import { ApplicationError } from "./applications";
import { digest } from "./services";
import { groupName } from "./testflight";
import {
  addMember,
  alreadyMember,
  boundGroup,
  invitationPolicy,
  listMembers,
  member,
  notifyMember,
  openBoundApp,
  requireInvitation,
  privateGroups,
  removeMember,
  resend,
  scopeOf,
  selectGroup,
  unavailableGroup,
  type TestFlightApp,
} from "./testflight-apple";
import { withAppLease, testFlightRegistry } from "./testflight-registry";
import type { SigningEnv } from "./types";

const invalidCode = () =>
  new ApplicationError(
    400,
    "testflight_code_invalid",
    "This invitation code is invalid or has expired."
  );
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const hashText = (value: string) => digest(new TextEncoder().encode(value));

export async function signingTesters(
  env: SigningEnv,
  app: TestFlightApp,
  groupId: string | null
): Promise<SigningTesters> {
  const result = await privateGroups(app);
  const selected =
    groupId === null
      ? (result.groups.find((item) => item.internal && item.name === groupName) ?? result.groups[0])
      : result.groups.find((item) => item.id === groupId);
  if (groupId !== null && !selected) throw unavailableGroup();
  const access = selected ? selectGroup(app, selected) : null;
  const [members, policy, codes] = access
    ? await Promise.all([
        listMembers(access),
        invitationPolicy(access),
        testFlightRegistry(env).listCodes(scopeOf(access)),
      ])
    : [null, null, []];
  return SigningTestersSchema.parse({
    appId: app.appId,
    bundleId: app.bundleId,
    groups: result.groups,
    groupId: selected?.id ?? null,
    canInvite: !!policy,
    testers: members?.items ?? [],
    truncated: result.truncated || !!members?.truncated,
    codes,
  });
}

export async function changeTesters(
  env: SigningEnv,
  app: TestFlightApp,
  input: SigningTesterAction
): Promise<SigningTesterResult> {
  if (input.appId !== app.appId) throw unavailableGroup();
  const { groups } = await privateGroups(app);
  const access = selectGroup(
    app,
    groups.find((item) => item.id === input.groupId)
  );
  const registry = testFlightRegistry(env);
  const target = scopeOf(access);
  const log = createLogger(env.LOG_LEVEL, {
    service: "actions-testflight",
    repoId: app.repositoryId,
  });
  if (input.action === "create-code") {
    await requireInvitation(access);
    const raw = Array.from(
      crypto.getRandomValues(new Uint8Array(20)),
      (value) => alphabet[value & 31]
    ).join("");
    const expiresAt = await registry.issue(target, await hashText(raw), raw.slice(-4));
    if (!expiresAt)
      throw new ApplicationError(
        409,
        "testflight_code_limit",
        "Revoke an outstanding code before issuing another."
      );
    log.info("testflight:code-created", { appId: app.appId, groupId: access.groupId });
    return { code: raw.match(/.{5}/g)?.join("-"), expiresAt };
  }
  await withAppLease(env, app.appId, async (lease) => {
    if (input.action === "revoke-code") {
      if (!(await registry.revoke(lease, target, input.codeId))) throw invalidCode();
    } else if (input.action === "invite") {
      if (await registry.teamReserved(lease, input.email)) throw alreadyMember();
      if (await member(access, { email: input.email })) throw alreadyMember();
      const policy = await requireInvitation(access);
      const id = await addMember(access, input.email);
      await notifyMember(access, policy, id);
    } else {
      const tester = await member(access, { id: input.testerId });
      if (!tester)
        throw new ApplicationError(
          404,
          "testflight_tester_missing",
          "The tester is not in this group."
        );
      if (input.action === "remove") {
        await removeMember(access, tester.id);
        await registry.forgetTester(lease, access.groupId, tester.id);
      } else {
        await requireInvitation(access);
        await resend(access, tester);
      }
    }
  });
  log.info("testflight:membership-updated", {
    appId: app.appId,
    groupId: access.groupId,
    operation: input.action,
  });
  return {};
}

async function redeem(env: SigningEnv, code: string, email: string): Promise<void> {
  const registry = testFlightRegistry(env);
  const hash = await hashText(code);
  const claimant = await hashText(code + ":" + email);
  const scope = await registry.lookup(hash);
  if (!scope || (scope.claimant && scope.claimant !== claimant)) throw invalidCode();
  if (scope.accepted) return;
  const app = await openBoundApp(env, scope);
  const access = await boundGroup(app, scope);
  await withAppLease(env, app.appId, async (lease) => {
    const current = await registry.lookup(hash);
    if (!current || current.id !== scope.id || (current.claimant && current.claimant !== claimant))
      throw invalidCode();
    if (current.accepted) return;
    if (await registry.teamReserved(lease, email)) throw alreadyMember();
    const existing = await member(access, { email });
    if (existing && !current.claimant) throw alreadyMember();
    const policy = await requireInvitation(access);
    if (!(await registry.claim(lease, current.id, claimant))) throw invalidCode();
    let id: string;
    try {
      id = existing?.id ?? (await addMember(access, email));
    } catch (cause) {
      if (
        cause instanceof ApplicationError &&
        cause.code !== "testflight_pending" &&
        (!current.claimant || cause.code === "testflight_not_eligible")
      ) {
        await registry.settleCode(lease, current.id, false);
      }
      throw cause;
    }
    await notifyMember(access, policy, id);
    await registry.settleCode(lease, current.id, true);
  });
}

export async function redeemTestFlightCode(request: Request, env: SigningEnv): Promise<Response> {
  const log = createLogger(env.LOG_LEVEL, { service: "actions-testflight" });
  try {
    if (request.method !== "POST") return errorResponse(405, "method_not_allowed", "Use POST.");
    const body = SigningCodeRedemptionSchema.safeParse(await readJsonLimited(request, 1024));
    if (!body.success) throw invalidCode();
    await redeem(env, body.data.code, body.data.email);
    log.info("testflight:code-redeemed", {});
    return dataResponse({ accepted: true });
  } catch (cause) {
    if (cause instanceof ApplicationError) {
      if (cause.code !== "testflight_code_invalid")
        log.warn("testflight:redemption-failed", { code: cause.code });
      if (
        [
          "testflight_code_invalid",
          "testflight_build_unavailable",
          "testflight_not_eligible",
          "testflight_already_member",
          "testflight_pending",
          "testflight_busy",
        ].includes(cause.code)
      )
        return errorResponse(cause.status, cause.code, cause.detail);
    } else log.warn("testflight:redemption-failed", { code: "unknown" });
    return errorResponse(503, "apple_connect_unavailable", "Unable to process this invitation.");
  }
}
