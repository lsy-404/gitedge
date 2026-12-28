import { DurableObject } from "cloudflare:workers";
import type { SigningTesters } from "../../../../packages/contracts/src/signing";
import type { SigningEnv } from "./types";
import { ApplicationError } from "./applications";
import { TeamEnrollments, type TeamChange } from "./testflight-enrollment";

export type TestFlightTarget = {
  repositoryId: string;
  profile: string;
  bundleId: string;
  appId: string;
  groupId: string;
};
export type TestFlightBinding = {
  email: string;
  state:
    | "team_pending"
    | "team_expired"
    | "team_review"
    | "processing"
    | "waiting"
    | "invited"
    | "removing";
  testerId: string | null;
  groupId: string;
  appId: string;
};
type InvitationCode = TestFlightTarget & { id: string; claimant: string | null; accepted: number };
export type Lease = { appId: string; token: string };
type CodeInfo = SigningTesters["codes"][number];

export function testFlightRegistry(env: SigningEnv) {
  return env.TESTFLIGHT_REGISTRY.getByName("invitations");
}

export const busy = () =>
  new ApplicationError(409, "testflight_busy", "Another TestFlight operation is in progress.");

export async function withAppLease<T>(
  env: SigningEnv,
  appId: string,
  action: (lease: Lease) => Promise<T>
): Promise<T> {
  const registry = testFlightRegistry(env);
  const lease = await registry.lock(appId);
  if (!lease) throw busy();
  try {
    return await action(lease);
  } finally {
    await registry.unlock(lease);
  }
}

export class TestFlightRegistry extends DurableObject<SigningEnv> {
  private readonly team: TeamEnrollments;

  constructor(ctx: DurableObjectState, env: SigningEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS codes (
        digest TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, hint TEXT NOT NULL,
        repository_id TEXT NOT NULL, profile TEXT NOT NULL, bundle_id TEXT NOT NULL,
        app_id TEXT NOT NULL, group_id TEXT NOT NULL, expires_at INTEGER NOT NULL, claimant TEXT,
        accepted INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS codes_by_group ON codes(repository_id, app_id, group_id, expires_at);
      CREATE INDEX IF NOT EXISTS codes_expiry ON codes(expires_at);
      CREATE TABLE IF NOT EXISTS bindings (
        repository_id TEXT NOT NULL, bundle_id TEXT NOT NULL, subject TEXT NOT NULL,
        app_id TEXT NOT NULL, group_id TEXT NOT NULL, email TEXT NOT NULL,
        state TEXT NOT NULL, tester_id TEXT,
        PRIMARY KEY(repository_id, bundle_id, subject, email), UNIQUE(app_id, email)
      );
      CREATE INDEX IF NOT EXISTS bindings_by_tester ON bindings(app_id, group_id, tester_id);
      CREATE TABLE IF NOT EXISTS leases (app_id TEXT PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL);
    `);
    this.team = new TeamEnrollments(ctx.storage, env, this);
  }

  async changeTeam(input: TeamChange) {
    return this.team.change(input);
  }

  override async alarm() {
    await this.team.alarm();
  }

  // A bounded lease serializes all Apple mutations for a single app.
  lock(appId: string): Lease | null {
    const token = crypto.randomUUID();
    const now = Date.now();
    const written = this.ctx.storage.sql.exec(
      `INSERT INTO leases VALUES(?,?,?) ON CONFLICT(app_id) DO UPDATE
       SET token=excluded.token, expires_at=excluded.expires_at WHERE leases.expires_at<=?`,
      appId,
      token,
      now + 180_000,
      now
    ).rowsWritten;
    return written ? { appId, token } : null;
  }

  unlock(lease: Lease): void {
    this.ctx.storage.sql.exec(
      "DELETE FROM leases WHERE app_id=? AND token=?",
      lease.appId,
      lease.token
    );
  }

  teamReserved(lease: Lease, email: string): boolean {
    this.check(lease, lease.appId);
    return !!this.ctx.storage.sql
      .exec("SELECT 1 FROM team_access WHERE app_id=? AND email=?", lease.appId, email)
      .toArray().length;
  }

  private check(lease: Lease, appId: string) {
    if (
      lease.appId !== appId ||
      !this.ctx.storage.sql
        .exec(
          "SELECT 1 FROM leases WHERE app_id=? AND token=? AND expires_at>?",
          appId,
          lease.token,
          Date.now()
        )
        .toArray().length
    )
      throw new Error("testflight_lease_expired");
  }

  listCodes(target: TestFlightTarget): CodeInfo[] {
    return this.ctx.storage.sql
      .exec<CodeInfo>(
        `SELECT id,hint,expires_at AS expiresAt,CASE WHEN claimant IS NULL THEN 'active' ELSE 'processing' END AS status
       FROM codes WHERE repository_id=? AND app_id=? AND group_id=? AND accepted=0 AND expires_at>? ORDER BY expires_at DESC LIMIT 20`,
        target.repositoryId,
        target.appId,
        target.groupId,
        Date.now()
      )
      .toArray();
  }

  issue(target: TestFlightTarget, digest: string, hint: string): number | null {
    return this.ctx.storage.transactionSync(() => {
      if (this.listCodes(target).length >= 20) return null;
      const now = Date.now();
      const expires = now + 86_400_000;
      const sql = this.ctx.storage.sql;
      sql.exec(
        "DELETE FROM codes WHERE digest IN (SELECT digest FROM codes WHERE expires_at<=? LIMIT 50)",
        now
      );
      sql.exec(
        `INSERT INTO codes(digest,id,hint,repository_id,profile,bundle_id,app_id,group_id,expires_at)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        digest,
        crypto.randomUUID(),
        hint,
        target.repositoryId,
        target.profile,
        target.bundleId,
        target.appId,
        target.groupId,
        expires
      );
      return expires;
    });
  }

  revoke(lease: Lease, target: TestFlightTarget, codeId: string): boolean {
    this.check(lease, target.appId);
    return (
      this.ctx.storage.sql.exec(
        "DELETE FROM codes WHERE id=? AND repository_id=? AND app_id=? AND group_id=? AND accepted=0",
        codeId,
        target.repositoryId,
        target.appId,
        target.groupId
      ).rowsWritten > 0
    );
  }

  lookup(digest: string): InvitationCode | null {
    return (
      this.ctx.storage.sql
        .exec<InvitationCode>(
          `SELECT id,repository_id AS repositoryId, profile,bundle_id AS bundleId,
       app_id AS appId,group_id AS groupId,claimant,accepted FROM codes WHERE digest=? AND expires_at>?`,
          digest,
          Date.now()
        )
        .toArray()[0] ?? null
    );
  }

  // Pin an uncertain Apple response to its original recipient until reconciled.
  claim(lease: Lease, id: string, claimant: string): boolean {
    this.check(lease, lease.appId);
    return (
      this.ctx.storage.sql.exec(
        `UPDATE codes SET claimant=? WHERE id=? AND app_id=? AND accepted=0 AND expires_at>? AND (claimant IS NULL OR claimant=?)`,
        claimant,
        id,
        lease.appId,
        Date.now(),
        claimant
      ).rowsWritten > 0
    );
  }

  settleCode(lease: Lease, id: string, accepted: boolean): void {
    this.check(lease, lease.appId);
    this.ctx.storage.sql.exec(
      accepted
        ? "UPDATE codes SET accepted=1 WHERE id=? AND app_id=?"
        : "UPDATE codes SET claimant=NULL WHERE id=? AND app_id=? AND accepted=0",
      id,
      lease.appId
    );
  }

  bindings(repositoryId: string, bundleId: string, subject: string): TestFlightBinding[] {
    return this.ctx.storage.sql
      .exec<TestFlightBinding>(
        `SELECT email,state,tester_id AS testerId,group_id AS groupId,app_id AS appId FROM bindings
       WHERE repository_id=? AND bundle_id=? AND subject=? ORDER BY email`,
        repositoryId,
        bundleId,
        subject
      )
      .toArray();
  }

  reserve(
    lease: Lease,
    target: TestFlightTarget,
    subject: string,
    email: string,
    single: boolean
  ): "ok" | "limit" | "taken" {
    this.check(lease, target.appId);
    return this.ctx.storage.transactionSync(() => {
      if (single && this.bindings(target.repositoryId, target.bundleId, subject).length)
        return "limit";
      const inserted = this.ctx.storage.sql.exec(
        `INSERT OR IGNORE INTO bindings(repository_id,bundle_id,subject,app_id,group_id,email,state)
         VALUES(?,?,?,?,?,?,'processing')`,
        target.repositoryId,
        target.bundleId,
        subject,
        target.appId,
        target.groupId,
        email
      ).rowsWritten;
      return inserted ? "ok" : "taken";
    });
  }

  setBinding(
    lease: Lease,
    subject: string,
    email: string,
    state: TestFlightBinding["state"] | null,
    testerId: string | null
  ): void {
    this.check(lease, lease.appId);
    if (!state) {
      this.ctx.storage.sql.exec(
        "DELETE FROM bindings WHERE app_id=? AND subject=? AND email=?",
        lease.appId,
        subject,
        email
      );
    } else {
      this.ctx.storage.sql.exec(
        "UPDATE bindings SET state=?,tester_id=? WHERE app_id=? AND subject=? AND email=?",
        state,
        testerId,
        lease.appId,
        subject,
        email
      );
    }
  }

  async forgetTester(lease: Lease, groupId: string, testerId: string): Promise<void> {
    this.check(lease, lease.appId);
    if (await this.team.removeTester(lease, groupId, testerId)) return;
    this.ctx.storage.sql.exec(
      "DELETE FROM bindings WHERE app_id=? AND group_id=? AND tester_id=?",
      lease.appId,
      groupId,
      testerId
    );
  }
}
