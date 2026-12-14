ALTER TABLE auth_sessions RENAME COLUMN recent_auth_at TO recent_auth_until;
UPDATE auth_sessions SET recent_auth_until = recent_auth_until + 600000 WHERE recent_auth_until > 0;
