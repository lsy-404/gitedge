ALTER TABLE actions_signing_source_token ADD COLUMN github_user_id TEXT;

CREATE TABLE actions_signing_trusted_sources (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  github_repository_id TEXT NOT NULL,
  full_name TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, repository_id, github_repository_id)
);

CREATE TABLE actions_signing_apple_team (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  settings_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, repository_id)
);

CREATE TABLE actions_signing_team_credentials (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('apple-development','apple-developer-id','apple-connect')),
  ciphertext TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, repository_id, kind)
);

CREATE TABLE actions_signing_apple_profiles (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  bundle_id TEXT NOT NULL,
  profile TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('connect','upload')),
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, repository_id, bundle_id)
);

CREATE TABLE actions_signing_applications (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios','macos')),
  digest TEXT NOT NULL,
  application_json TEXT NOT NULL,
  source_json TEXT NOT NULL,
  trust TEXT NOT NULL CHECK (trust IN ('own','authorized')),
  state TEXT NOT NULL CHECK (state IN ('pending','approved','rejected','superseded')),
  profile_revision TEXT CHECK (profile_revision IS NULL OR length(profile_revision) = 40),
  provision_state TEXT CHECK (provision_state IS NULL OR provision_state IN ('skipped','succeeded','failed')),
  provision_detail TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE UNIQUE INDEX actions_signing_applications_pending ON actions_signing_applications(owner_id, repository_id, name) WHERE state = 'pending';
CREATE INDEX actions_signing_applications_list ON actions_signing_applications(owner_id, repository_id, state, created_at DESC);
