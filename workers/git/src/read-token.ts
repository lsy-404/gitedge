const TOKEN_TTL_SECONDS = 86_400;
const REUSE_MARGIN_MS = 3_600_000;
const MAX_ENTRIES = 256;

interface CachedToken {
  readonly token: Promise<ArtifactsCreateTokenResult>;
  readonly expiresAt: number;
}

const cache = new Map<string, CachedToken>();

/**
 * Returns a read token for the repository, reused within the isolate until shortly before expiry.
 * Callers must not revoke it; Artifacts bills token creation and revocation per call.
 */
export async function cachedReadToken(
  repo: Pick<ArtifactsRepo, "createToken">,
  name: string
): Promise<ArtifactsCreateTokenResult> {
  const now = Date.now();
  const hit = cache.get(name);
  if (hit && hit.expiresAt - REUSE_MARGIN_MS > now) {
    try {
      return await hit.token;
    } catch {
      if (cache.get(name) === hit) cache.delete(name);
    }
  }
  for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
  const token = repo.createToken("read", TOKEN_TTL_SECONDS);
  const entry = { token, expiresAt: now + TOKEN_TTL_SECONDS * 1000 };
  cache.set(name, entry);
  try {
    return await token;
  } catch (error) {
    if (cache.get(name) === entry) cache.delete(name);
    throw error;
  }
}
