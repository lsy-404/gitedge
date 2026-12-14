# Account security

Auth owns recovery, second factors and re-authentication. All state is in D1 (`migrations/0023_account_security.sql`).

## Recovery codes

Ten single-use codes (`xxxxx-xxxxx`). Only SHA-256 hashes bound to the user are stored; plaintext is shown once, when the first second factor is enabled or when codes are regenerated. Regeneration replaces every earlier code. A code is spent atomically, so a replay fails.

"Forgot password" accepts a username and an unused code, sets the new password and revokes every session and every sign-in still waiting for a second factor. Wrong usernames and wrong codes return the same response through the same database path, and attempts are rate limited per account and per client address. Password sign-in also spends a full password derivation for unknown usernames, so response time does not reveal which accounts exist. Accounts without a password (SSO or GitHub only) cannot use it.

## Email

An account may add one email. A verification link (24 hours, single use, hashed at rest) must be opened before the address counts. Addresses verified by another account get no email and the same response. When the optional `EMAIL` binding is configured (see [configuration](configuration.md#account-security)), "Forgot password" also offers an emailed reset link: 30 minutes, single use, hashed at rest. The request always answers 202 whether or not an account matches. Changing or removing the address invalidates every outstanding verification and reset link. The reset page removes the token from the address bar once loaded. Without the binding the UI hides email features and the endpoints answer 503. If the account has two-step verification, the reset also requires an authenticator or recovery code.

## Two-step verification

Authenticator apps use RFC 6238 (SHA-1, 6 digits, 30 s, plus or minus one step) through `otpauth`; the matched time step is stored so a code, or any earlier one, cannot be reused. Secrets are AES-GCM encrypted with `TOTP_ENCRYPTION_KEY`. Enrollment shows a QR code and confirms with a code. Disabling needs the account password and a current code.

Passkeys use `@simplewebauthn/server`; the relying party ID is the hostname of `PUBLIC_ORIGIN` (or the request origin). They work for passwordless sign-in (user verification required) and as a second factor after the password. Credentials can be renamed and removed.

Two-step verification is on when an authenticator app or any passkey exists. Password sign-in then returns an `mfaToken` valid for five minutes and five attempts; it is spent on success. Because each correct password issues a new token, second-factor attempts are also limited to five per minute per account, shared with the factor check of an emailed reset. Accepted factors are an authenticator code, a passkey assertion or a recovery code. Replacing or removing `TOTP_ENCRYPTION_KEY` makes enrolled authenticator codes fail until the original key is restored; affected users can still sign in with a passkey or recovery code.

GitHub and SSO sign-ins are not challenged by GitEdge; their identity provider enforces multi-factor policy (see [SSO](sso.md#account-and-verification-behavior)).

## Re-authentication

Each session stores `recent_auth_until`, the time until which its latest identity confirmation holds. Sign-in, `POST /api/auth/reauth` with a password, authenticator code, recovery code or passkey, and signing in again at a linked SSO provider (`POST /api/auth/sso/:provider/reauth`) set it 10 minutes ahead (`RECENT_AUTH_WINDOW_MS`). A provider step-up (`POST /api/auth/sso/:provider/step-up-complete`, see [SSO configuration](sso.md)) sets it to the duration the user chose at the provider (a single use counts as 10 minutes), at most 7 days (`RECENT_AUTH_MAX_MS`). Until then the session may change the password, email, authenticator app, passkeys and recovery codes, create personal access tokens, delete, purge or transfer repositories, and delete organizations. Otherwise those routes answer 403 `reauth_required`. Changing the password keeps only the current session.

### Using the claim from other services

Auth's `/session` returns `recentAuthUntil` and the Gateway forwards it as the trusted header `X-GitEdge-Recent-Auth` (stripped from inbound requests). Services read it with `readTrustedUser(request).recentAuthUntil` and gate sensitive actions with `requireRecentAuth(user)` from `src/worker/common/http.ts`, which answers 403 `reauth_required` once that time has passed. Agent sessions and personal access tokens never carry the claim, so they cannot perform these actions. The web client shows the confirmation form (`ReauthPrompt`) when an action is refused this way and repeats the action once the user confirms.

## Disabled and deleted accounts

A site administrator can disable an account that is not itself a site administrator. Auth then refuses its sign-ins, ends its browser sessions and revokes its agent sessions (their forks hold direct Artifacts credentials), and rejects its personal access tokens and Git credentials at validation, so those resume if the account is enabled again. Deleting an account (confirmation with the username and a recent re-authentication) is permanent: credentials, second factors, linked identities and profile are removed, and the username stays reserved. Security-relevant changes (tokens, authenticator apps, passkeys, recovery codes, password, export, deletion) appear in the account's security log at `GET /api/auth/audit-log`.
