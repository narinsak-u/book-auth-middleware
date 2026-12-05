# Central SSO Session Management (`SESS`)

## 1. Purpose

Verify Central Identity's browser **Central SSO Session** lifecycle: session creation, inspection via the Authentication Portal and `GET /api/auth/get-session`, persistence across navigations/reloads, central sign-out and server-side session invalidation, isolation across independent browser contexts, revocation triggers (password reset and operator identity disable), and configured expiry behavior.

Central Identity owns only the **Central SSO Session**. Each Relying Party owns its own independent **Application Session**; cross-application session and logout boundaries are verified in [Cross-application SSO](./cross-app-sso.md) (`CROSSAPP`).

## 2. Sub-features

- `SESS.creation`: Establish a Central SSO Session cookie upon successful credential sign-in (`SIGNIN`).
- `SESS.inspection`: Inspect active vs. absent Central SSO Session state via `/` and read-only `GET /api/auth/get-session`.
- `SESS.persistence`: Preserve an active Central SSO Session across page reloads and navigation between `/` and `/sign-in`.
- `SESS.signout`: End the Central SSO Session via `Sign out of Central Identity` (`POST /api/auth/sign-out`) and confirm server-side invalidation.
- `SESS.context-isolation`: Confirm independent browser contexts do not share a Central SSO Session.
- `SESS.invalidation`: Confirm Central SSO Session invalidation on password reset (`revokeSessionsOnPasswordReset: true`), Better Auth session revocation APIs, and operator `disable:central-identity`.
- `SESS.expiry`: Document configured `7`-day Central SSO Session expiry (`session.expiresIn`) and runtime verification limits.

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /` shows `Central SSO Session active` and `Your Central Identity is ready.` when signed in; an unauthenticated browser visit client-navigates to `/sign-in`.
- Browser portal: `GET /sign-in` (renders the active session panel instead of the sign-in form when a Central SSO Session already exists and no pending OIDC `resume` redirect applies).
- Browser action: `Sign out of Central Identity` button on the active session panel.
- HTTP API (Better Auth, documented in local OpenAPI):
  - `GET /api/auth/get-session`
  - `GET /api/auth/list-sessions`
  - `POST /api/auth/sign-out`
  - `POST /api/auth/revoke-session`
  - `POST /api/auth/revoke-sessions`
- Operator CLI: `CENTRAL_IDENTITY_EMAIL=<email> bun run disable:central-identity` (`apps/server/src/disable-central-identity.ts`).

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md).
- Fresh managed WebKit tab opened via Eval's `browser` tool.
- A verified disposable Central Identity created during the current run via [`ENROLL`](./enrollment.md) with known credentials.
- For `SESS-05` (independent browser contexts): ability to open a second isolated browser context/session (or separate HTTP client without the first context's cookie jar).

## 5. Business rules

- **Central SSO Session vs. RP Application Session**:
  - A **Central SSO Session** is Central Identity's own browser session stored in PostgreSQL (`session` table) and carried by Central Identity's session cookie. It authenticates a person during later OIDC authorization requests from Relying Parties.
  - An **Application Session** is owned independently by Book Bidding or Read in Peace after that RP validates an OIDC response. Ending a Central SSO Session does **not** terminate existing RP Application Sessions (explicitly stated in the portal UI: `Signing out here is central only. Existing Book Bidding and Read in Peace Application Sessions remain active until you sign out in each application or they expire.`). No OIDC backchannel or frontchannel logout is implemented.
- **Cookie naming and attributes**:
  - Development (`NODE_ENV !== "production"`): `cookiePrefix: "central-identity"` produces `central-identity.session_token=...` with `Secure` disabled on `http://localhost:8080`, avoiding localhost cookie collisions with Relying Parties.
  - Production and test-production (`NODE_ENV === "production"`): uses Better Auth default prefix `better-auth.session_token=...` with `useSecureCookies: true` (requires `https://`).
- **Session inspection**:
  - Unauthenticated `GET /api/auth/get-session` returns HTTP `200` with JSON body `null`.
  - An unauthenticated browser visit to `/` client-navigates to `/sign-in`; the feature does not assert an HTTP `302`.
  - Authenticated `GET /` and `GET /sign-in` render `Central SSO Session active`, `Your Central Identity is ready.`, and `Sign out of Central Identity`.
- **Sign-out and invalidation**:
  - Activating `Sign out of Central Identity` calls `POST /api/auth/sign-out`, transitions the panel to `Central SSO Session ended` (with toast `Central SSO Session ended.`), clears the browser session cookie, and invalidates the server-side `session` record so subsequent `GET /api/auth/get-session` calls (even replaying the old cookie) return `null`.
  - Password reset revokes all existing Central SSO Sessions (`emailAndPassword.revokeSessionsOnPasswordReset: true`; see [`RECOV-03`](./recovery.md)).
  - `disable:central-identity` sets `user.disabled = true` and deletes all rows in `session` for that user in a single transaction, leaving existing RP Application Sessions active.
- **Session lifetime**: Configured as `session.expiresIn = 7 * 24 * 60 * 60` (`604800` seconds / `7` days) in `apps/server/src/auth.ts`.

## 6. Verification procedures

### Browser portal procedure (Level 1)

1. **Unauthenticated baseline (`SESS-02`)**: Before signing in, open `http://localhost:8080/` in a fresh managed WebKit tab. Confirm client-side navigation to `/sign-in` and verify read-only `GET /api/auth/get-session` returns HTTP `200` with `null`.
2. **Creation and inspection (`SESS-01`, `SESS-02`)**: Complete credential sign-in per [`SIGNIN-01`](./sign-in.md). Confirm `/` displays `Central SSO Session active` and `Your Central Identity is ready.`. Verify read-only `GET /api/auth/get-session` in the same browser context returns a non-null session (do not save the response body or cookie). Save a redacted snapshot and an identity-free result region screenshot.
3. **Persistence (`SESS-03`)**: Reload `/` and navigate to `/sign-in`. Confirm both still show `Central SSO Session active` without prompting for credentials and `GET /api/auth/get-session` remains active.
4. **Independent browser context isolation (`SESS-05`)**: From a fresh unauthenticated HTTP request (or a separate isolated browser context that does not share the signed-in tab's cookies), request `GET http://localhost:8080/api/auth/get-session` and confirm it returns `null`, while the original signed-in context remains active.
5. **Central sign-out and invalidation (`SESS-04`)**: In the signed-in tab, activate `Sign out of Central Identity`. Wait for `Central SSO Session ended`. Confirm read-only `GET /api/auth/get-session` returns `null`. Navigate to `/` and confirm client-side navigation to `/sign-in`. Save a clean signed-out snapshot and screenshot (contains no identity). Do not infer RP Application Session sign-out from this check.
6. **Invalidation via password reset (`SESS-06`)**: Cross-reference [`RECOV-03`](./recovery.md) / `auth.test.ts` (do not duplicate if already executed in the same run).
7. **Expiry (`SESS-07`)**: Do not mutate the database during standard browser verification. Mark runtime `7`-day expiry verification as `BLOCKED` (or `NOT_RUN`) unless a dedicated automated test fixture expires a disposable `session.expires_at` row.

### HTTP / CLI / automated test procedure

- **Cookie prefix and Secure attribute**: Covered in `apps/server/src/auth.test.ts` (`completes approved OAuth authorization and Basic token exchange without consent` checks `central-identity.session_token=` for HTTP vs. `better-auth.session_token=` + `Secure` for HTTPS).
- **Server-side revocation on sign-out / password reset**: Verified via `GET /api/auth/get-session` with the previously issued cookie returning `null` (`auth.test.ts` tests revocation on password reset; HTTP check can verify `POST /api/auth/sign-out` invalidates a previously captured cookie in memory without logging the cookie).
- **Operator identity disable**: Against the disposable Compose stack, run `docker compose ... exec -e CENTRAL_IDENTITY_EMAIL=<disposable-email> auth bun run disable:central-identity` (only on a disposable identity created by this run), then confirm `GET /api/auth/get-session` returns `null`.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `SESS-01` | Doctor passed; verified disposable identity created in this run. | Sign in via `/sign-in` (or `POST /api/auth/sign-in/email`). | Central SSO Session is created (`central-identity.session_token` cookie in HTTP dev; `better-auth.session_token` with `Secure` in HTTPS prod/test-prod); portal renders `Central SSO Session active`. | Browser (WebKit) + HTTP check | Redacted active-session snapshot; identity-free region screenshot; `proof.txt` noting non-null `get-session` and cookie attribute check without raw cookie value. | Does not create or validate RP Application Sessions. |
| `SESS-02` | Doctor passed; clean browser context (and then signed-in context). | Open `/` and call `GET /api/auth/get-session` while signed out, then repeat while signed in. | A signed-out browser visit to `/` client-navigates to `/sign-in` and `get-session` returns `200` `null`; signed-in `/` renders active session panel and `get-session` returns active session. | Browser (WebKit) + read-only HTTP check | Client-navigation note; redacted signed-in snapshot; `proof.txt` entry. | Never store the raw `get-session` JSON body in evidence. |
| `SESS-03` | `SESS-01` active Central SSO Session. | Reload `/` and navigate to `/sign-in`. | Active Central SSO Session persists across reload and `/sign-in` navigation without re-prompting for credentials. | Browser (WebKit) | Redacted post-reload snapshot; `proof.txt` entry confirming `get-session` remains non-null. | Covers single-browser reload persistence only. |
| `SESS-04` | `SESS-01` active Central SSO Session. | Activate `Sign out of Central Identity`, check `GET /api/auth/get-session`, then open `/`. | Panel shows `Central SSO Session ended`; `get-session` returns `null`; visiting `/` client-navigates to `/sign-in`; old session cookie is rejected if replayed via HTTP. | Browser (WebKit) + HTTP check | Clean signed-out snapshot and screenshot; sanitized status notes in `proof.txt`. | Proves Central SSO Session termination only; does **not** revoke existing RP Application Sessions (see `CROSSAPP-06`). |
| `SESS-05` | `SESS-01` active Central SSO Session in Context A. | Inspect `/` and `GET /api/auth/get-session` from an independent unauthenticated Context B (or clean HTTP client). | Context B receives `null` from `get-session`; a browser visit to `/` client-navigates to `/sign-in`; Context A remains authenticated. | Browser (WebKit) + isolated HTTP check | `proof.txt` recording Context A active and Context B unauthenticated. | Managed WebKit tabs within the same browser app may share a default profile; verify cookie isolation using a clean HTTP client or separate context if tabs share storage. |
| `SESS-06` | Active Central SSO Session for a disposable identity created in this run. | Trigger invalidation via (a) password reset (`RECOV-03`) or (b) `disable:central-identity` CLI. | Server revokes the user's Central SSO Sessions; `GET /api/auth/get-session` with the old cookie returns `null`. | Automated integration tests (`auth.test.ts`) / CLI + HTTP check | Sanitized test/HTTP outcome in `proof.txt` (no cookies or emails recorded). | `auth.test.ts` has a DB-gated test that runs `disable-central-identity.ts` and checks session/OAuth grant revocation, plus a concurrent session-creation test; runtime remains `NOT_RUN` unless that test ran in this verification. |
| `SESS-07` | Disposable Compose stack. | Verify `7`-day (`604800s`) session expiry rejects expired sessions. | Expired Central SSO Session is treated as unauthenticated (`get-session` returns `null`). | **BLOCKED** for standard runtime verification (source inspection confirms `session.expiresIn: 7 * 24 * 60 * 60`) | `proof.txt` marking `BLOCKED` and citing missing automated expiry test / clock control. | No automated expiry test or short-TTL verification override exists; do not alter production/runtime config during docs verification. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`SESS`), verification method, environment, preconditions, expected vs. actual behavior, result state, sanitized artifact paths, and limitations.
- Redacted active-session snapshot, identity-free active-session screenshot, and clean signed-out snapshot/screenshot.
- **Strictly excluded from all evidence**: raw `session_token` cookies, `Set-Cookie` headers, `get-session` or `list-sessions` JSON payloads, user emails/names, and session IDs/tokens.

## 9. Related implementation files

- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`advanced.useSecureCookies`, `advanced.cookiePrefix`, `session.expiresIn`, `emailAndPassword.revokeSessionsOnPasswordReset`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (OpenAPI session endpoints documentation, `onRequest` disabled-user check)
- [apps/server/src/disable-central-identity.ts](../../../../apps/server/src/disable-central-identity.ts) (transactional `user.disabled = true` + `session` deletion)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Portal`, `SignOut`, `authClient.getSession`, `authClient.signOut`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`session` table)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (unauthenticated `GET /api/auth/get-session` returns `200` `null`; cookie name and `Secure` attribute assertion in `completes approved OAuth authorization and Basic token exchange without consent`; session revocation after password reset in `requests password resets without disclosing account existence and rejects replay`; Central SSO Session remains active after disabling an OIDC Client in `disabling one client rejects old and new OIDC requests...`).

## 11. Gotchas and security boundaries

- **Never claim Central sign-out ends RP sessions**: Central Identity does not implement OIDC backchannel or frontchannel logout. Book Bidding and Read in Peace Application Sessions remain active until each RP's own sign-out or session expiry.
- **Portal UI scope for multi-session management**: Local OpenAPI documents Better Auth's `GET /api/auth/list-sessions`, `POST /api/auth/revoke-session`, and `POST /api/auth/revoke-sessions`, but the Authentication Portal UI exposes only `Sign out of Central Identity` (`POST /api/auth/sign-out`).
- **Shared cookie jar caveat**: On `localhost`, ports do not isolate cookies. Central Identity uses `central-identity.session_token` in development specifically so it does not collide with RP cookies, and two managed WebKit tabs in the same browser profile may share cookies — use a separate context or cookie-less HTTP client when verifying `SESS-05`.
- **No cookie logging**: Never print, snapshot, or save `Set-Cookie`, `Cookie`, or `get-session` bodies. Delete any temporary in-memory session variables during Cleanup.

## 12. Out-of-scope behavior

- Credential sign-in validation and error handling (covered in [`SIGNIN`](./sign-in.md)).
- Cross-application Central SSO Session reuse and RP Application Session sign-out isolation (covered in [`CROSSAPP`](./cross-app-sso.md)).
- OIDC access/refresh token revocation or backchannel logout (not implemented in this repository).
