import { z } from "zod";
import { createLogger } from "../../../../src/worker/common/logger";
import { readJsonLimited } from "../../../../src/worker/common/readText";
import { ApplicationError } from "./applications";
import { testFlightPortal } from "./testflight";
import {
  addMember,
  alreadyMember,
  boundGroup,
  member,
  notifyMember,
  openBoundApp,
  originalGroup,
  pendingInvitation,
  removeMember,
  requireInvitation,
  scopeOf,
  unavailableGroup,
  type TestFlightApp,
  type GroupAccess,
} from "./testflight-apple";
import {
  grantSchema,
  inviteTeam,
  planAccess,
  resolveAccess,
  revokeAccess,
  teamReview,
  teamUnavailable,
} from "./testflight-team";
import type {
  Lease,
  TestFlightBinding,
  TestFlightRegistry,
  TestFlightTarget,
} from "./testflight-registry";
import type { SigningEnv } from "./types";

export type TeamChange = {
  bundleId: string;
  subject: string;
  email: string;
  action: "apply" | "unbind" | "link-existing";
  licenseId?: string;
};
type Outcome = { ok: true; handled: boolean } | { ok: false; code: string; status: number };
const metadata = z.object({
  profile: z.string(),
  licenseId: z.string().min(1).max(128),
  grant: grantSchema,
  joining: z.boolean(),
  attempts: z.number().int().nonnegative(),
});
type Enrollment = TestFlightTarget &
  TestFlightBinding & { subject: string } & z.infer<typeof metadata>;
type Stored = TestFlightBinding & {
  repositoryId: string;
  bundleId: string;
  subject: string;
  metadata: string;
};
const selection = `SELECT b.repository_id AS repositoryId,b.bundle_id AS bundleId,b.subject,b.email,
  b.app_id AS appId,b.group_id AS groupId,b.state,b.tester_id AS testerId,t.metadata
  FROM team_access t JOIN bindings b ON b.app_id=t.app_id AND b.email=t.email`;
const delay = (attempt: number) => [30, 60, 120, 180, 300, 600, 900][Math.min(6, attempt)] * 1000;
const idle = new Set<TestFlightBinding["state"]>(["team_review", "team_expired", "invited"]);
const unpack = (row: Stored): Enrollment => ({
  ...row,
  ...metadata.parse(JSON.parse(row.metadata)),
});

export class TeamEnrollments {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly env: SigningEnv,
    private readonly registry: TestFlightRegistry
  ) {
    storage.sql.exec(`CREATE TABLE IF NOT EXISTS team_access (
     app_id TEXT NOT NULL,email TEXT NOT NULL,metadata TEXT NOT NULL,next_at INTEGER,
     PRIMARY KEY (app_id,email),
     FOREIGN KEY (app_id,email) REFERENCES bindings(app_id,email) ON DELETE RESTRICT
   );
   CREATE INDEX IF NOT EXISTS team_access_due ON team_access(next_at) WHERE next_at IS NOT NULL;`);
  }

  private get(appId: string, email: string) {
    const row = this.storage.sql
      .exec<Stored>(selection + " WHERE t.app_id=? AND t.email=?", appId, email)
      .toArray()[0];
    return row && unpack(row);
  }

  private async schedule() {
    const next = this.storage.sql
      .exec<{ at: number }>(
        "SELECT next_at AS at FROM team_access WHERE next_at IS NOT NULL ORDER BY next_at LIMIT 1"
      )
      .toArray()[0];
    if (!next) await this.storage.deleteAlarm();
    else await this.storage.setAlarm(Math.max(Date.now() + 1000, next.at));
  }

  private write(lease: Lease, entry: Enrollment, next: number | null) {
    this.registry.setBinding(lease, entry.subject, entry.email, entry.state, entry.testerId);
    this.storage.sql.exec(
      `INSERT INTO team_access(app_id,email,metadata,next_at) VALUES(?,?,?,?)
      ON CONFLICT(app_id,email) DO UPDATE SET metadata=excluded.metadata,next_at=excluded.next_at`,
      entry.appId,
      entry.email,
      JSON.stringify(metadata.parse(entry)),
      next
    );
  }

  private async save(
    lease: Lease,
    entry: Enrollment,
    state: TestFlightBinding["state"],
    next = Date.now() + 180_000
  ) {
    entry.state = state;
    this.storage.transactionSync(() => this.write(lease, entry, idle.has(state) ? null : next));
    await this.schedule();
  }

  private async clear(lease: Lease, entry: Enrollment) {
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        "DELETE FROM team_access WHERE app_id=? AND email=?",
        entry.appId,
        entry.email
      );
      this.registry.setBinding(lease, entry.subject, entry.email, null, null);
    });
    await this.schedule();
  }

  async removeTester(lease: Lease, groupId: string, testerId: string) {
    const row = this.storage.sql
      .exec<Stored>(
        selection + " WHERE b.app_id=? AND b.group_id=? AND b.tester_id=?",
        lease.appId,
        groupId,
        testerId
      )
      .toArray()[0];
    if (!row) return false;
    const entry = unpack(row);
    entry.testerId = null;
    entry.joining = false;
    entry.attempts = 0;
    await this.save(lease, entry, "removing", Date.now());
    return true;
  }

  async change(input: TeamChange, scheduled?: Enrollment): Promise<Outcome> {
    const log = createLogger(this.env.LOG_LEVEL, { service: "actions-testflight-team" });
    try {
      const config = testFlightPortal(this.env, input.bundleId);
      if (!config?.teamAccess || config.externalGroup) throw unavailableGroup();
      const app = await openBoundApp(this.env, { ...config, bundleId: input.bundleId });
      if (scheduled && app.appId !== scheduled.appId) throw teamReview();
      const lease = this.registry.lock(app.appId);
      if (!lease) return { ok: false, status: 409, code: "testflight_busy" };
      try {
        const rows = this.registry.bindings(app.repositoryId, app.bundleId, input.subject);
        const previous = rows.find((row) => row.email === input.email);
        if (previous && previous.appId !== app.appId) throw teamReview();
        const entry = this.get(app.appId, input.email);
        if (scheduled && (!entry || !previous || idle.has(entry.state)))
          return { ok: true, handled: true };
        if (!entry && previous) return { ok: true, handled: false };
        if (
          entry &&
          (!previous ||
            entry.subject !== input.subject ||
            entry.repositoryId !== app.repositoryId ||
            entry.bundleId !== app.bundleId)
        )
          throw alreadyMember();
        if (entry && entry.profile !== app.profile) throw teamReview();
        if (!entry && input.action === "unbind") return { ok: true, handled: true };
        const remove = scheduled ? entry.state === "removing" : input.action === "unbind";
        if (!remove && (!input.licenseId || (entry && entry.licenseId !== input.licenseId)))
          throw teamReview();
        if (!remove && entry?.state === "removing") throw pendingInvitation();
        if (!remove && entry?.state === "invited") return { ok: true, handled: true };
        if (!remove && entry?.state === "team_review") throw teamReview();
        if (input.action === "link-existing" && entry) throw teamReview();
        if (!entry && rows.length)
          throw new ApplicationError(
            409,
            "testflight_limit",
            "Unbind your current Apple ID first."
          );
        if (!entry || (!remove && entry.state === "team_expired")) {
          await this.start(app, lease, input, entry);
        } else {
          if (remove && entry.state !== "removing") {
            entry.attempts = 0;
            await this.save(lease, entry, "removing");
          }
          await this.advance(app, lease, entry, remove);
        }
        log.info("testflight:team-updated", {
          appId: app.appId,
          operation: remove ? "unbind" : input.action,
        });
        return { ok: true, handled: true };
      } finally {
        this.registry.unlock(lease);
      }
    } catch (error) {
      const failure = error instanceof ApplicationError ? error : pendingInvitation();
      log.warn("testflight:team-failed", { code: failure.code, scheduled: !!scheduled });
      return { ok: false, code: failure.code, status: failure.status };
    }
  }

  private async eligible(bundleId: string, subject: string, licenseId: string) {
    const config = testFlightPortal(this.env, bundleId);
    const secret = this.env.TESTFLIGHT_ELIGIBILITY_KEY;
    if (!config?.teamAccess || !secret) throw teamUnavailable();
    const response = await fetch(config.teamAccess.eligibilityUrl, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + secret },
      body: JSON.stringify({ subject, licenseId }),
    });
    if (response.status !== 200) throw teamUnavailable();
    const body = z
      .strictObject({ active: z.boolean() })
      .safeParse(await readJsonLimited(response, 1024));
    if (!body.success) throw teamUnavailable();
    return body.data.active;
  }

  private async start(app: TestFlightApp, lease: Lease, input: TeamChange, replacing?: Enrollment) {
    const { email, subject, licenseId } = input;
    if (!licenseId || !(await this.eligible(app.bundleId, subject, licenseId)))
      throw new ApplicationError(403, "license_required", "An active license is required.");
    const access = await boundGroup(app);
    if (!access.internal) throw unavailableGroup();
    const current = await member(access, { email });
    if (input.action === "link-existing") {
      if (!current) throw teamReview();
      const grant = await planAccess(app, email);
      if (grant.kind !== "existing") throw teamReview();
      const entry: Enrollment = {
        ...scopeOf(access),
        email,
        subject,
        licenseId,
        grant,
        state: "invited",
        testerId: current.id,
        attempts: 0,
        joining: false,
      };
      this.storage.transactionSync(() => {
        if (this.registry.reserve(lease, entry, subject, email, true) !== "ok")
          throw alreadyMember();
        this.write(lease, entry, null);
      });
      return;
    }
    if (current) throw alreadyMember();
    const policy = await requireInvitation(access);
    const grant = await planAccess(app, email);
    const entry: Enrollment = {
      ...scopeOf(access),
      email,
      subject,
      licenseId,
      grant,
      state: "processing",
      testerId: null,
      attempts: 0,
      joining: false,
    };
    this.storage.transactionSync(() => {
      if (replacing) {
        this.storage.sql.exec(
          "DELETE FROM team_access WHERE app_id=? AND email=?",
          entry.appId,
          email
        );
        this.registry.setBinding(lease, subject, email, null, null);
      }
      const reserved = this.registry.reserve(lease, entry, subject, email, true);
      if (reserved !== "ok") throw alreadyMember();
      this.write(lease, entry, Date.now() + 180_000);
    });
    await this.schedule();
    if (grant.kind === "sending") {
      try {
        entry.grant = await inviteTeam(app, email);
      } catch (error) {
        if (
          error instanceof ApplicationError &&
          ["testflight_team_conflict", "testflight_team_unavailable"].includes(error.code)
        )
          await this.clear(lease, entry);
        else await this.save(lease, entry, "team_review");
        throw error;
      }
      await this.save(lease, entry, "processing");
    }
    await this.advance(app, lease, entry, false, { access, policy });
  }

  private async advance(
    app: TestFlightApp,
    lease: Lease,
    entry: Enrollment,
    remove: boolean,
    prepared?: { access: GroupAccess; policy: { automatic: boolean } }
  ) {
    try {
      const waiting = entry.grant.kind === "pending";
      if (!remove && !prepared && !waiting)
        remove = !(await this.eligible(entry.bundleId, entry.subject, entry.licenseId));
      entry.grant = await resolveAccess(app, entry.email, entry.grant, remove);
      if (!remove && !prepared && waiting && entry.grant.kind === "granted")
        remove = !(await this.eligible(entry.bundleId, entry.subject, entry.licenseId));
      if (remove) {
        await this.save(lease, entry, "removing");
        if (entry.testerId || entry.joining) {
          const access = await originalGroup(app, entry.groupId);
          if (access) {
            if (!access.internal) throw teamReview();
            const tester = await member(
              access,
              entry.testerId ? { id: entry.testerId } : { email: entry.email }
            );
            if (tester) {
              if (tester.email?.toLowerCase() !== entry.email) throw teamReview();
              await removeMember(access, tester.id);
            }
          }
          entry.testerId = null;
          entry.joining = false;
          await this.save(lease, entry, "removing");
        }
        await revokeAccess(app, entry.email, entry.grant);
        await this.clear(lease, entry);
        return;
      }
      if (entry.grant.kind === "expired") {
        await this.save(lease, entry, "team_expired");
        return;
      }
      if (entry.grant.kind === "pending") {
        if (entry.state === "team_pending") entry.attempts++;
        await this.save(
          lease,
          entry,
          "team_pending",
          Math.min(entry.grant.expiresAt ?? Infinity, Date.now() + delay(entry.attempts))
        );
        return;
      }
      if (entry.grant.kind !== "existing" && entry.grant.kind !== "granted") throw teamReview();
      if (entry.state === "team_pending") entry.attempts = 0;
      await this.save(lease, entry, "processing");
      const access = prepared?.access ?? (await boundGroup(app));
      if (!access.internal || access.groupId !== entry.groupId) throw teamReview();
      const policy = prepared?.policy ?? (await requireInvitation(access));
      const current = await member(access, { email: entry.email });
      if (current && (!entry.joining || (entry.testerId && current.id !== entry.testerId)))
        throw teamReview();
      if (!current) {
        entry.joining = true;
        await this.save(lease, entry, "processing");
      }
      entry.testerId = current?.id ?? (await addMember(access, entry.email));
      await this.save(lease, entry, "processing");
      await notifyMember(access, policy, entry.testerId);
      await this.save(lease, entry, "invited");
    } catch (error) {
      const code = error instanceof ApplicationError ? error.code : "unknown";
      if (code === "testflight_not_eligible" && !entry.testerId) entry.joining = false;
      entry.attempts++;
      const review =
        code === "testflight_team_review" ||
        code === "testflight_team_conflict" ||
        entry.attempts >= 320;
      if (review) {
        await this.save(lease, entry, "team_review");
        throw teamReview();
      }
      await this.save(
        lease,
        entry,
        remove ? "removing" : entry.state,
        Date.now() + delay(entry.attempts)
      );
      throw error;
    }
  }

  async alarm() {
    const row = this.storage.sql
      .exec<Stored>(selection + " WHERE t.next_at<=? ORDER BY t.next_at LIMIT 1", Date.now())
      .toArray()[0];
    if (!row) return this.schedule();
    const entry = unpack(row);
    // Leave a recovery alarm if fetching the signed profile fails before the lease is acquired.
    const recovery = Date.now() + 180_000;
    this.storage.sql.exec(
      "UPDATE team_access SET next_at=? WHERE app_id=? AND email=?",
      recovery,
      entry.appId,
      entry.email
    );
    await this.schedule();
    try {
      const result = await this.change(
        { ...entry, action: entry.state === "removing" ? "unbind" : "apply" },
        entry
      );
      if (!result.ok) {
        entry.attempts++;
        this.storage.transactionSync(() => {
          const stop = entry.attempts >= 320 || result.code === "testflight_team_review";
          const written = this.storage.sql.exec(
            "UPDATE team_access SET next_at=?,metadata=? WHERE app_id=? AND email=? AND next_at=?",
            stop ? null : Date.now() + delay(entry.attempts),
            JSON.stringify(metadata.parse(entry)),
            entry.appId,
            entry.email,
            recovery
          ).rowsWritten;
          if (written && stop)
            this.storage.sql.exec(
              "UPDATE bindings SET state='team_review' WHERE app_id=? AND email=? AND subject=?",
              entry.appId,
              entry.email,
              entry.subject
            );
        });
      }
    } finally {
      await this.schedule();
    }
  }
}
