import { z } from "zod";
import {
  SigningProfileSchema,
  type SigningCredentialKind,
} from "../../../../packages/contracts/src/signing";
import { createLogger } from "../../../../src/worker/common/logger";
import { credentialSchemas, digest, installSigningCredential, openEnvelope } from "./services";
import type { SigningEnv } from "./types";

interface Candidate {
  readonly value: unknown;
  readonly updatedAt: number;
  readonly profile: string;
}

const storedSchema = z
  .object({
    certificate_p12: z.string().optional(),
    certificate_password: z.string().optional(),
    notarization: z.unknown().optional(),
    provisioning_profile: z.string().optional(),
    extension_profiles: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();

/** Moves the credentials stored per profile revision into the account's global credentials and provisioning profiles. */
export async function consolidateProfileCredentials(env: SigningEnv): Promise<void> {
  const log = createLogger(env.LOG_LEVEL, { service: "actions-signing-credentials" });
  const rows = await env.DB.prepare(
    `SELECT c.owner_id,c.repository_id,c.profile_revision,c.platform,c.ciphertext,c.updated_at,p.profile_json
    FROM actions_signing_credentials c JOIN actions_signing_profiles p
    ON p.owner_id=c.owner_id AND p.repository_id=c.repository_id AND p.revision=c.profile_revision AND p.revoked_at IS NULL`
  ).all<{
    owner_id: string;
    repository_id: string;
    profile_revision: string;
    platform: string;
    ciphertext: string;
    updated_at: number;
    profile_json: string;
  }>();
  if (!rows.results?.length) return;
  const existing = await env.DB.prepare(
    `SELECT owner_id,repository_id,kind FROM actions_signing_global_credentials`
  ).all<{ owner_id: string; repository_id: string; kind: string }>();
  const present = new Set(
    (existing.results ?? []).map((row) => `${row.owner_id}:${row.repository_id}:${row.kind}`)
  );
  const candidates = new Map<string, Candidate[]>();
  const profiles = new Map<string, Map<string, string>>();
  const add = (scope: string, kind: SigningCredentialKind, candidate: Candidate) => {
    if (present.has(`${scope}:${kind}`)) return;
    const key = `${scope}:${kind}`;
    candidates.set(key, [...(candidates.get(key) ?? []), candidate]);
  };
  for (const row of rows.results) {
    const scope = `${row.owner_id}:${row.repository_id}`;
    const profile = SigningProfileSchema.parse(JSON.parse(row.profile_json));
    let stored: z.infer<typeof storedSchema>;
    try {
      stored = storedSchema.parse(
        await openEnvelope(
          env,
          row.ciphertext,
          `${row.owner_id}:${row.repository_id}:${row.profile_revision}:${row.platform}`
        )
      );
    } catch {
      log.warn("signing-credentials:consolidate-unreadable", { profile: profile.name });
      continue;
    }
    const base = { updatedAt: row.updated_at, profile: profile.name };
    const certificate = {
      certificate_p12: stored.certificate_p12,
      certificate_password: stored.certificate_password,
    };
    if (row.platform === "ios") {
      add(scope, "apple-development", { ...base, value: certificate });
      const own = new Map(profiles.get(scope));
      const bundleId = profile.policy.project.ios?.bundle_id;
      if (bundleId && stored.provisioning_profile) own.set(bundleId, stored.provisioning_profile);
      for (const [id, value] of Object.entries(stored.extension_profiles ?? {})) own.set(id, value);
      profiles.set(scope, own);
    } else if (row.platform === "macos") {
      add(scope, "apple-developer-id", { ...base, value: certificate });
      add(scope, "apple-connect", { ...base, value: stored.notarization });
    } else if (row.platform === "windows" || row.platform === "android") {
      add(scope, row.platform, { ...base, value: stored });
    }
  }
  for (const [key, list] of candidates) {
    const [ownerId, repositoryId, kind] = key.split(":") as [string, string, SigningCredentialKind];
    const valid = list.filter((item) => credentialSchemas[kind].safeParse(item.value).success);
    if (!valid.length) {
      log.warn("signing-credentials:consolidate-invalid", { kind, sources: list.length });
      continue;
    }
    const groups = new Map<string, string[]>();
    for (const item of valid) {
      const fingerprint = await digest(
        new TextEncoder().encode(JSON.stringify(credentialSchemas[kind].parse(item.value)))
      );
      groups.set(fingerprint, [...(groups.get(fingerprint) ?? []), item.profile]);
    }
    const chosen = valid.reduce((newest, item) =>
      item.updatedAt > newest.updatedAt ? item : newest
    );
    await installSigningCredential(env, ownerId, repositoryId, kind, chosen.value);
    log.info("signing-credentials:consolidated", {
      kind,
      chosen: chosen.profile,
      groups: [...groups.values()].map((names) => names.join(",")),
    });
  }
  for (const [scope, own] of profiles) {
    const [ownerId, repositoryId] = scope.split(":") as [string, string];
    const now = Date.now();
    const results = await env.DB.batch(
      [...own].map(([bundleId, profile]) =>
        env.DB.prepare(
          `INSERT INTO actions_signing_apple_profiles(owner_id,repository_id,bundle_id,profile,source,expires_at,updated_at) VALUES(?,?,?,?,'upload',NULL,?)
          ON CONFLICT(owner_id,repository_id,bundle_id) DO NOTHING`
        ).bind(ownerId, repositoryId, bundleId, profile, now)
      )
    );
    const added = results.reduce((total, result) => total + (result.meta.changes ?? 0), 0);
    if (added) log.info("signing-credentials:consolidated-profiles", { bundles: [...own.keys()] });
  }
}
