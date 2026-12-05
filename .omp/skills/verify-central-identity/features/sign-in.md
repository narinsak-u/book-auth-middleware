# Sign-in (`SIGNIN`)

## 1. Purpose

Verify how a person authenticates to Central Identity through the Authentication Portal using a verified Central Identity's username or email and password, how rejected credentials and unverified accounts are handled safely, how configured External Provider options are surfaced, and how sign-in continues a valid OIDC authorization request.

Central SSO Session inspection, persistence, and sign-out lifecycle checks live in [Central SSO Session Management](./session-management.md) (`SESS`). External Provider linking and Reviewed Recovery live in [External Provider Linking](./provider-linking.md) (`PROVLINK`).

## 2. Sub-features

- `SIGNIN.password` (`password`): Authenticate with a verified Central Identity's email or username and password.
- `SIGNIN.failure` (`failure`): Reject invalid credentials with a generic authentication error without disclosing account existence.
- `SIGNIN.unverified` (`unverified`): Restrict sign-in for accounts whose email has not been verified and display the verification notice when redirected with `EMAIL_NOT_VERIFIED`.
- `SIGNIN.provider` (`provider`): Surface External Provider sign-in buttons according to `/api/auth/config` and distinguish UI visibility from actual provider credential configuration.
- `SIGNIN.oidc-continuation` (`oidc-continuation`): Preserve a valid Better Auth OIDC authorization query across credential sign-in and resume `/api/auth/oauth2/authorize`.

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /sign-in` (direct sign-in form; accepts optional `?verified=1`, `?error=EMAIL_NOT_VERIFIED`, `?error=...`, `?oauth_query=...`, signed `?client_id=...&sig=...`, or `?resume_client_id=...&resume_redirect_uri=...`).
- Browser portal navigation: `GET /` client-navigates unauthenticated visitors to `/sign-in`; authenticated visitors see the active Central SSO Session panel (see [`SESS`](./session-management.md)).
- Relying Party redirect: Following an RP's OIDC authorization redirect lands on `/sign-in` when no Central SSO Session exists.
- HTTP API (Better Auth): `POST /api/auth/sign-in/email`, `POST /api/auth/sign-in/username`, `GET /api/auth/config`, `GET /api/auth/get-session`.

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md) (for local browser or HTTP checks).
- Fresh managed WebKit tab opened via Eval's `browser` tool.
- For `SIGNIN-02` / `SIGNIN-03` (failure / generic error): no pre-seeded user required; use a unique nonexistent `verify-$RUN_ID@example.test` identity.
- For `SIGNIN-01` (successful sign-in): a verified Central Identity created during the current run via [`ENROLL`](./enrollment.md) whose username, email, and password are known.
- For `SIGNIN-04` (unverified restriction): an unverified Central Identity created in the current run before following its Mailpit verification link.
- For `SIGNIN-06` (OIDC continuation): prerequisites of [`OIDCAUTH`](./oidc-authorization.md) (registered enabled OIDC Client and Relying Party authorization request).
- For `SIGNIN-05` (live External Provider sign-in): configured Google/GitHub OAuth app credentials and isolated test provider accounts (unavailable in default local Compose -> **BLOCKED**).

## 5. Business rules

- Credential authentication accepts either email (`identifier` containing `@` -> `POST /api/auth/sign-in/email`) or username (`POST /api/auth/sign-in/username`).
- New Central Identities require verified email before credential sign-in (`emailAndPassword.requireEmailVerification: true`).
- Portal credential failures always display the generic alert `That username or email and password did not match. Check them and try again.` regardless of whether the identity exists, the password is wrong, or the email is unverified.
- Server API `POST /api/auth/sign-in/username` returns the same HTTP status and response body for nonexistent usernames and wrong passwords.
- When `/sign-in` loads with `?error=EMAIL_NOT_VERIFIED` (or `error_description` containing `email not verified`), the portal displays `Verify your email address before signing in.`. Any other `?error=` query displays `Sign-in was refused. Use the provider already linked to your identity; matching email never links accounts.`.
- Rate limiting is enabled globally (`10` requests per `60s`) with stricter limits on `/sign-in/email` and `/sign-in/username` (`5` requests per `60s`).
- `GET /api/auth/config` returns `{ oauthEnabled, identityDeletionEnabled }`. `oauthEnabled` is `true` when `NODE_ENV !== "production"` or `TEST_PRODUCTION === "true"` and is `false` in real production. `identityDeletionEnabled` is independently `true` for `NODE_ENV` `development` or `test`, or in `test-production`; it is `false` in real production. The portal renders `Continue with Google` and `Continue with GitHub` whenever `oauthEnabled` is `true`, even if provider credentials are empty. Identity deletion behavior is covered by [`PROFILE-06`](./profile-management.md).
- On successful sign-in with an active `oauth_query` (or signed `client_id` + `sig`), the portal resumes `/api/auth/oauth2/authorize?<oauth_query>`. Without an OIDC request, it navigates to `/` and displays `Central SSO Session active`.
- Successful and failed credential sign-ins emit sanitized JSON audit logs (`authentication.success` / `authentication.failure`, `action: "credential_sign_in"`, HTTP `status`) without credentials or identity fields.

## 6. Verification procedures

### Browser portal procedure (Level 1)

1. Confirm Doctor passed and open `http://localhost:8080/sign-in` in a fresh managed WebKit tab.
2. **Empty form baseline**: Wait for the `Sign in to Central Identity` form to appear; save an empty-form snapshot and screenshot before entering values.
3. **Invalid credentials (`SIGNIN-02` / `SIGNIN-03`)**: Fill `Username or email` with `verify-$RUN_ID@example.test` and `Password` with a unique invalid value. Activate `Sign in`, wait for `role="alert"` displaying `That username or email and password did not match. Check them and try again.`. Inspect `requests()` for method, query-free path, and error status only. Clear entered form fields through the page before saving a result screenshot.
4. **Unverified account (`SIGNIN-04`)**: After registering a disposable account in [`ENROLL-01`](./enrollment.md) and before following its Mailpit verification link, attempt credential sign-in on `/sign-in`. Confirm sign-in is rejected with the generic alert and `GET /api/auth/get-session` returns `null`. Optionally open `/sign-in?error=EMAIL_NOT_VERIFIED` to confirm the unverified alert text.
5. **Valid credential sign-in (`SIGNIN-01`)**: After email verification completes in [`ENROLL-02`](./enrollment.md), open `/sign-in`, enter the run's verified email (or username) and password, and activate `Sign in`. Wait for `Central SSO Session active` and `Your Central Identity is ready.`. Verify the session with read-only `GET /api/auth/get-session` in the same browser context (do not save the response body). Save a snapshot with the test email redacted and a screenshot of a region that omits the identity. For full session persistence and sign-out checks, continue in [`SESS`](./session-management.md).
6. **External provider availability (`SIGNIN-05`)**: Check `GET /api/auth/config` (`oauthEnabled`) and observe whether `Continue with Google` / `Continue with GitHub` buttons render. Do not drive third-party login against real personal credentials; report live provider sign-in as **BLOCKED**.
7. **OIDC continuation (`SIGNIN-06`)**: Follow [`OIDCAUTH-01`](./oidc-authorization.md) and [`OIDCAUTH-04`](./oidc-authorization.md) from a registered Relying Party instead of hand-crafting an authorization URL.

### HTTP / automated test procedure

- Against a running local stack with Mailpit, execute `TEST_PROVIDER_URL=http://localhost:8080 TEST_MAILPIT_URL=http://localhost:8025 bun run --filter @central-identity/server test:integration` to exercise username and email sign-in after verification and generic error parity for missing vs. wrong password.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `SIGNIN-01` | Doctor passed; verified disposable Central Identity created in this run. | Open `/sign-in`, submit valid email (or username) and password via `Sign in`. | Portal navigates to `/` and shows `Central SSO Session active`; read-only `GET /api/auth/get-session` in the same context returns an active session. | Browser (WebKit) + read-only HTTP check | Empty-form screenshot/snapshot; redacted active-session snapshot; identity-free result screenshot; `proof.txt` entry confirming non-null session check. | Does not verify RP Application Session creation (see `CROSSAPP`). |
| `SIGNIN-02` | Doctor passed; clean browser context. | Open `/sign-in`, submit nonexistent `verify-$RUN_ID@example.test` and invalid password. | Auth request fails (`4xx`); alert shows `That username or email and password did not match. Check them and try again.`; no Central SSO Session is created. | Browser (WebKit) | Empty-form screenshot; cleared-form error screenshot/snapshot; sanitized method/path/status note; `proof.txt` entry. | Covers nonexistent-identity rejection only, not valid sign-in. |
| `SIGNIN-03` | Doctor passed; verified disposable Central Identity exists. | Submit wrong password for the existing identity (email and/or username) and compare with nonexistent identity error. | Portal displays the same generic alert text; server API `/api/auth/sign-in/username` returns identical HTTP status and body for nonexistent vs. wrong-password requests. | Browser (WebKit) / Automated integration test | Redacted error snapshot or sanitized integration test result; `proof.txt` entry. | Rate limit (`5/60s`) may trigger `429` if retried rapidly from one IP. |
| `SIGNIN-04` | Doctor passed; newly registered disposable identity before Mailpit verification. | Attempt sign-in on `/sign-in` with the unverified account's credentials; verify `/sign-in?error=EMAIL_NOT_VERIFIED` banner. | Credential sign-in fails with no session (`get-session` returns `null`); `?error=EMAIL_NOT_VERIFIED` renders `Verify your email address before signing in.`. | Browser (WebKit) + read-only HTTP check | Redacted alert snapshot; cleared-form screenshot; `proof.txt` entry confirming `get-session` is `null`. | Direct form submission catches errors into the generic mismatch message rather than displaying the specific `EMAIL_NOT_VERIFIED` query banner. |
| `SIGNIN-05` | Doctor passed; local Compose defaults (empty Google/GitHub credentials) or real production (`oauthEnabled: false`). | Inspect `GET /api/auth/config` and `/sign-in` provider buttons; attempt live external-provider sign-in only if an isolated test provider boundary exists. | In local dev, `oauthEnabled` is `true` and buttons render even with empty credentials; in real production, `oauthEnabled` is `false` and buttons are hidden. Live external-provider login is **BLOCKED** without isolated test provider credentials. | HTTP check + Browser inspection (live flow: **BLOCKED**) | Sanitized `/api/auth/config` status/boolean summary; `proof.txt` entry marking live external sign-in `BLOCKED`. | Local Compose defaults leave `GOOGLE_*`/`GITHUB_*` empty; no local mock External Provider exists. |
| `SIGNIN-06` | Doctor passed; Relying Party and isolated DB running with enabled OIDC Client (see [`OIDCAUTH`](./oidc-authorization.md)). | Start sign-in from RP, land on `/sign-in` with valid authorization query, and submit verified credentials. | Portal continues to `/api/auth/oauth2/authorize` and returns an authorization code to the exact registered RP callback. | Browser (WebKit) / Cross-app browser test | Pre-authorization and clean post-callback RP proof only (see [`OIDCAUTH`](./oidc-authorization.md) and [`CROSSAPP`](./cross-app-sso.md)). | **BLOCKED** when running Central Identity alone without a running RP or provisioned OIDC Client. |

## 8. Required evidence

- Record in `verification-evidence/$RUN_ID/proof.txt`: Scenario ID, Feature ID (`SIGNIN`), verification method, environment, preconditions, expected vs. actual behavior, result (`PASS`, `FAIL`, `BLOCKED`, `INCONCLUSIVE`, or `NOT_RUN`), sanitized evidence file paths, and limitations.
- Capture before/after snapshots and screenshots only when free of identities and secrets: empty form before input, cleared form after error, and an identity-free region for success.
- For network assertions from `requests()`, record only HTTP method, query-free path, and status code.
- Never record raw passwords, test emails (redact in snapshots/reports), session cookies, `get-session` response bodies, authorization codes, or OAuth query strings.

## 9. Related implementation files

- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Portal`, `submitPassword`, `signIn`, `oauthEnabled` config fetch, error/verified banners, OIDC continuation)
- [apps/web/src/routes/sign-in.tsx](../../../../apps/web/src/routes/sign-in.tsx) and [apps/web/src/routes/index.tsx](../../../../apps/web/src/routes/index.tsx)
- [apps/web/src/auth-client.ts](../../../../apps/web/src/auth-client.ts) (`oauthProviderClient`, `usernameClient`)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`emailAndPassword`, `username` plugin, `rateLimit`, `socialProviders`, `oauthEnabled`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`GET /api/auth/config`, credential sign-in audit logging, disabled-user check on `/api/auth/oauth2/authorize`)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`verifies open registration before username and email sign-in`, generic error parity for nonexistent vs. wrong-password username sign-in, `GET /api/auth/config` returning `{ oauthEnabled: true }`). The suite-level HTTP group is skipped without `TEST_PROVIDER_URL`; only selected reset/email tests additionally require `TEST_MAILPIT_URL`.

## 11. Gotchas and security boundaries

- **Visible provider buttons do not prove configured providers**: `GET /api/auth/config` derives `oauthEnabled` from `NODE_ENV !== "production" || TEST_PRODUCTION === "true"`, not from whether `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` or `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` are populated. Local Compose defaults leave those credentials empty, so clicking `Continue with Google`/`Continue with GitHub` fails locally.
- **Disabled Central Identity check scope**: `apps/server/src/index.ts` blocks disabled identities with `403` on `/api/auth/oauth2/authorize`, and `disable-central-identity.ts` deletes existing `session` rows, but `onRequest` does not separately intercept `/api/auth/sign-in/*`. Do not claim credential sign-in blocks a disabled identity without verifying current server behavior.
- **Rate limits**: Submitting more than `5` attempts to `/api/auth/sign-in/email` or `/api/auth/sign-in/username` within `60` seconds triggers Better Auth rate limiting.
- **Session boundary**: Credential sign-in establishes only a Central SSO Session; it does not create RP Application Sessions. See [`SESS`](./session-management.md) and [`CROSSAPP`](./cross-app-sso.md).
- **Redaction**: Always redact the run's test email and never log passwords, cookies, or full request metadata.

## 12. Out-of-scope behavior

- Central SSO Session persistence, multi-context isolation, and sign-out lifecycle (covered in [`SESS`](./session-management.md)).
- New account creation and email verification (covered in [`ENROLL`](./enrollment.md)).
- Password reset and return-path sanitization (covered in [`RECOV`](./recovery.md)).
- External Provider account linking and Reviewed Recovery (covered in [`PROVLINK`](./provider-linking.md)).
- Server-side OIDC token exchange and RP Application Session creation (covered in [`OIDCTOKEN`](./oidc-token-exchange.md) and [`CROSSAPP`](./cross-app-sso.md)).
