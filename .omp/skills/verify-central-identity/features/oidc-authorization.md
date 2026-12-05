# OIDC Authorization (`OIDCAUTH`)

## 1. Purpose

Verify Central Identity's OIDC authorization endpoint (`GET /api/auth/oauth2/authorize`) and Authentication Portal continuation flows: validating registered enabled OIDC Clients, rejecting unknown/disabled/unapproved clients and unregistered callbacks, issuing authorization codes without a consent screen for approved clients, continuing authorization after Central sign-in, and safely restarting authorization after enrollment or recovery interruption.

Server-side token exchange, PKCE verification, ID token validation, and UserInfo checks live in [OIDC Token Exchange and Validation](./oidc-token-exchange.md) (`OIDCTOKEN`). Operator client lifecycle commands live in [OIDC Client Management](./oidc-client-management.md) (`OIDCCLIENT`). End-to-end Relying Party Application Session behavior lives in [Cross-application SSO](./cross-app-sso.md) (`CROSSAPP`).

## 2. Sub-features

- `OIDCAUTH.authorize` (`authorize`): Initiate an OIDC authorization request for an approved, enabled OIDC Client and skip user consent (`skipConsent: true`).
- `OIDCAUTH.client-rejection` (`client-rejection`): Reject unknown, disabled, or unapproved (`skipConsent !== true`) OIDC Clients at `/api/auth/oauth2/authorize`, and reject disabled Central Identities with `403`.
- `OIDCAUTH.redirect-validation` (`redirect-validation`): Enforce exact registered `redirect_uri` matching and protocol/origin constraints (`https:` always; `http://localhost:<port>` only in local development).
- `OIDCAUTH.callback` (`callback`): Redirect to the exact registered callback with an authorization `code` and preserved `state`.
- `OIDCAUTH.resume` (`resume`): Continue a valid authorization request across Central sign-in, and restart authorization safely via `/api/auth/relying-party-destination` after enrollment or recovery interrupts the signed authorization query.

## 3. User-facing and operator-facing entry points

- Relying Party sign-in controls (recommended for browser verification):
  - Book Bidding: `http://localhost:5173` (sign-in callback `http://localhost:5173/api/auth/callback/central-identity`).
  - Read in Peace: `http://localhost:3001` (sign-in callback `http://localhost:3001/api/auth/callback/central-identity`).
- OIDC authorization endpoint: `GET /api/auth/oauth2/authorize` (redirects unauthenticated browsers to `/sign-in` with signed query parameters).
- Portal continuation destination lookup: `GET /api/auth/relying-party-destination?client_id=<id>&redirect_uri=<uri>`.
- Portal routes participating in continuation: `/sign-in`, `/sign-up` (`?oauth_query=...`), `/forgot-password` (`?returnTo=...`).

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md).
- For `OIDCAUTH-02` (unknown client rejection) and `OIDCAUTH-06` (relying-party destination validation with invalid input): Central Identity alone is sufficient (HTTP check).
- For `OIDCAUTH-01`, `OIDCAUTH-03`, `OIDCAUTH-04`, `OIDCAUTH-05` via HTTP/integration tests: a provisioned disposable OIDC Client in this run's database (see [`OIDCCLIENT`](./oidc-client-management.md)) and a verified disposable Central Identity.
- For browser RP-initiated verification (`OIDCAUTH-01`, `OIDCAUTH-04`, `OIDCAUTH-05`): Book Bidding and/or Read in Peace running against **isolated databases** (never their normal development database volumes), with enabled local OIDC Clients, exact registered callbacks, backend client secrets, and a verified Central Identity test account.

## 5. Business rules

- **Approved clients only**: The `approved-oauth-clients` hook runs before `/oauth2/authorize` and `/oauth2/token`. Any client that does not exist, has `disabled === true`, or has `skipConsent !== true` is rejected with `401` (`OAuth client is not approved`).
- **Disabled Central Identity**: `onRequest` in `apps/server/src/index.ts` checks `user.disabled` on `/api/auth/oauth2/authorize` when a Central SSO Session exists and responds `403 Central Identity is disabled`.
- **Exact callback validation**: `validateRedirectUri` requires both `registeredUris.includes(uri)` and `allowedOAuthCallback(new URL(uri))`. Localhost HTTP callbacks (`http://localhost:<port>...`) are allowed **only** when `NODE_ENV !== "production"` and `TEST_PRODUCTION !== "true"`. Unregistered paths, unregistered localhost ports (e.g., `:5999`), non-localhost HTTP, and `http://127.0.0.1` are rejected (`302` redirect to `/api/auth/error?error=invalid_redirect`).
- **No user consent screen**: Approved first-party clients are provisioned with `skip_consent: true`; `/oauth/consent` has no frontend route and must not appear during approved flows.
- **Sign-in continuation**: When unauthenticated, Better Auth redirects to `/sign-in` carrying `oauth_query` (or signed `client_id` + `sig`). After credential sign-in, `Portal` navigates to `/api/auth/oauth2/authorize?<oauth_query>`, issuing `code` and preserving `state` to the exact registered callback.
- **Enrollment/recovery interruption and restart**: `authorizationResume()` keeps **only** `client_id` and `redirect_uri` (discarding expired `oauth_query`, `state`, and `sig`) as `resume_client_id` and `resume_redirect_uri` across email verification (`/sign-in?verified=1&resume_client_id=...&resume_redirect_uri=...`) or password recovery (`returnTo`). After the user signs in on `/sign-in`, `Portal` queries `GET /api/auth/relying-party-destination?client_id=...&redirect_uri=...`:
  - Exact registered enabled client + allowed callback -> `200 { destination: "<origin>" }`; portal redirects to the RP origin so the RP starts a fresh authorization request.
  - Unknown, disabled, or unregistered callback -> `400 { destination: null }`; portal shows `Your original application request expired. Return to that application and start sign-in again.`.
  - Missing/empty parameters -> `422 { type: "validation" }`.
- **Audit logging**: Successful authorization redirects containing `code` emit `{"event":"authentication.success","action":"oidc_authorization","status":302}` without logging the code, state, or user identity.

## 6. Verification procedures

### HTTP / protocol procedure (Central Identity only — Level 2)

1. **Unknown client rejection (`OIDCAUTH-02`)**: Send `GET /api/auth/oauth2/authorize` with `response_type=code`, a random `client_id`, `redirect_uri=https://unknown.example.test/callback`, `scope=openid`, random `state`, and S256 `code_challenge` (`redirect: "manual"`). Confirm status `>= 400` (`401`) and body contains `not approved`.
2. **Disabled / unapproved client rejection (`OIDCAUTH-02`)**: With a disposable disabled client (see [`OIDCCLIENT-05`](./oidc-client-management.md)), verify `GET /api/auth/oauth2/authorize` returns `401` containing `not approved` and `GET /api/auth/relying-party-destination` returns `400 { destination: null }`.
3. **Exact redirect URI validation (`OIDCAUTH-03`)**: With a provisioned disposable client, send `GET /api/auth/oauth2/authorize` with (a) an unregistered path on the same origin and (b) an unregistered localhost port (e.g., `5999`). Confirm `302` redirect to `/api/auth/error` with `error=invalid_redirect` (never redirecting to the unregistered callback).
4. **Authorized callback & state preservation (`OIDCAUTH-01`)**: With an active Central SSO Session cookie and a valid S256 PKCE `authorize` request for a provisioned client, send `GET /api/auth/oauth2/authorize?...` (`redirect: "manual"`). Confirm `302` to the exact registered `redirect_uri`, matching `state`, non-empty `code`, no `error`, and no `/oauth/consent`. Do not log or save `code` or `state`.
5. **Relying-party destination lookup (`OIDCAUTH-06`)**: Query `GET /api/auth/relying-party-destination` with (a) exact registered client + callback (`200 { destination: "<origin>" }`), (b) unregistered callback (`400 { destination: null }`), and (c) empty `client_id=` (`422 { type: "validation" }`).

### Browser portal procedure (requires RP — Level 2/3)

1. Confirm Central Identity Doctor passed and the target RP is running against an isolated database with a registered client. If the RP or isolated DB is unavailable, mark browser RP-initiated scenarios **BLOCKED**.
2. **RP-initiated sign-in and continuation (`OIDCAUTH-04`)**: Start from the RP's sign-in control (not a hand-built authorize URL). Confirm redirect to Central Identity `/sign-in`. Authenticate with the run's verified disposable Central Identity, confirm authorization resumes without `/oauth/consent`, and verify the browser lands back on a clean RP page with an active RP session (see [`CROSSAPP`](./cross-app-sso.md)). Do not capture or record the authorize URL or callback URL while it contains `code`, `state`, or `sig`.
3. **Enrollment interruption and restart (`OIDCAUTH-05`)**: Start from an RP sign-in control while unauthenticated, click `Create a Central Identity` on `/sign-in`, complete registration and Mailpit verification (`ENROLL`), verify `/sign-in?verified=1` carries only `resume_client_id` and `resume_redirect_uri` (no `oauth_query` or `sig`), sign in, and confirm the portal redirects to the registered RP origin so the RP initiates a fresh authorization request.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `OIDCAUTH-01` | Doctor passed; provisioned enabled OIDC Client and verified Central SSO Session. | Send valid S256 PKCE `GET /api/auth/oauth2/authorize` (via RP or authenticated HTTP). | `302` redirect to exact registered `redirect_uri` with `code` and original `state`; consent screen is skipped. | HTTP / Automated integration test / Browser (with RP) | Sanitized status (`302`), callback origin+path match assertion, state-match boolean, no-consent assertion in `proof.txt`. | Browser RP-initiated check is **BLOCKED** without a running RP; never record `code` or `state`. |
| `OIDCAUTH-02` | Doctor passed (plus disposable disabled/unapproved client for disabled check). | Call `GET /api/auth/oauth2/authorize` with (a) unknown `client_id`, (b) disabled `client_id`, or (c) `skipConsent !== true` client. | Server rejects with `401` (`OAuth client is not approved`); no redirect to callback occurs. | HTTP / Automated integration test | Sanitized method, query-free path, status (`401`), and error assertion in `proof.txt`. | Unapproved (`skipConsent !== true`) check requires an unapproved DB fixture (`TEST_OIDC_UNAPPROVED_CLIENT_ID`). |
| `OIDCAUTH-03` | Doctor passed; provisioned enabled OIDC Client. | Call `GET /api/auth/oauth2/authorize` with an unregistered callback path or unregistered localhost port (e.g., `:5999`). | Server redirects (`302`) to `/api/auth/error?error=invalid_redirect`; never redirects to the unregistered URI. | HTTP / Automated integration test | Sanitized status (`302`) and `/api/auth/error` (`error=invalid_redirect`) assertion in `proof.txt`. | Localhost HTTP callbacks are allowed only in local development; production/test-production reject all HTTP callbacks. |
| `OIDCAUTH-04` | Doctor passed; RP running with isolated DB and registered client; no active Central SSO Session. | Click RP sign-in, authenticate on Central `/sign-in`, and allow browser to continue. | Central Identity resumes `/api/auth/oauth2/authorize`, redirects to exact RP callback with `code` + `state`, and browser reaches a clean RP page. | Browser (WebKit) / Cross-app browser test | Pre-authorization and clean post-callback RP screenshots/snapshots only; `proof.txt` entry. | **BLOCKED** if Book Bidding / Read in Peace and their isolated DBs are unavailable. Token exchange and RP session assertions belong in `OIDCTOKEN` and `CROSSAPP`. |
| `OIDCAUTH-05` | Doctor passed; RP running with isolated DB (or unit test for `authorization-resume.ts`). | Start from RP sign-in, click `Create a Central Identity`, complete enrollment + Mailpit verification, then sign in on `/sign-in`. | Verification link strips `oauth_query`/`sig` and retains only `resume_client_id` + `resume_redirect_uri`; after sign-in, portal resolves origin via `/api/auth/relying-party-destination` and redirects to RP origin to restart auth. | Browser (WebKit) + Unit test (`authorization-resume.test.ts`) | Redacted `/sign-in?verified=1` snapshot (confirming no `sig`/`oauth_query`) and post-restart RP origin note in `proof.txt`. | Browser end-to-end is **BLOCKED** without a running RP; unit test covers URL transformation only. |
| `OIDCAUTH-06` | Doctor passed; provisioned client (for positive case). | Query `GET /api/auth/relying-party-destination` with registered callback, unregistered/disabled callback, and empty `client_id`. | Registered enabled callback returns `200 { destination: "<origin>" }`; unregistered/disabled returns `400 { destination: null }`; empty param returns `422 { type: "validation" }`. | HTTP / Automated integration test | Sanitized query-free path, status codes (`200`/`400`/`422`), and destination-origin assertions in `proof.txt`. | This helper does not check `skipConsent`; a returned origin is not authorization approval. `/oauth2/authorize` separately rejects unapproved clients. |
| `OIDCAUTH-07` | Doctor passed; verified disposable identity with active Central SSO Session, then disabled via `disable:central-identity`. | Attempt `GET /api/auth/oauth2/authorize` using the disabled identity's session (or confirm session deleted). | `disable:central-identity` deletes existing sessions and `onRequest` blocks `/api/auth/oauth2/authorize` with `403 Central Identity is disabled` if a session exists. | CLI + HTTP check | Sanitized status/outcome note in `proof.txt`. | Not yet covered by an automated test in `auth.test.ts`. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`OIDCAUTH`), verification method, environment, preconditions, expected vs. actual behavior, result state, sanitized artifact paths, and limitations.
- For browser flows, capture screenshots/snapshots **only** before authorization starts or after the RP lands on a clean post-callback page.
- **Strictly excluded from all evidence**: full authorize URLs, `oauth_query`, `sig`, callback URLs containing `code` or `state`, authorization codes, PKCE verifiers, session cookies, and client secrets.

## 9. Related implementation files

- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`approved-oauth-clients` plugin, `oauthProvider` plugin, `validateRedirectUri`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`onRequest` disabled-identity check, `onAfterHandle` OIDC audit log, `GET /api/auth/relying-party-destination`)
- [apps/server/src/provision-oauth-client.ts](../../../../apps/server/src/provision-oauth-client.ts) (`allowedOAuthCallback`)
- [apps/server/src/disable-central-identity.ts](../../../../apps/server/src/disable-central-identity.ts)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Portal` OIDC query detection, continuation, and `relying-party-destination` redirect)
- [apps/web/src/authorization-resume.ts](../../../../apps/web/src/authorization-resume.ts) (`authorizationResume`, `resumeSignInPath`, `verificationCallback`)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`rejects unknown OAuth clients at public authorization and token endpoints`, `rejects an unregistered localhost callback port`, `rejects unapproved OAuth clients at public authorization and token endpoints`, `completes approved OAuth authorization and Basic token exchange without consent`, `disabling one client rejects old and new OIDC requests...`, `restores only a registered relying-party origin after authorization state expires`, `relying-party-destination` `422` validation).
- [apps/web/src/authorization-resume.test.ts](../../../../apps/web/src/authorization-resume.test.ts) (`verification preserves the registered Relying Party destination without carrying expired authorization state`, `does not retain an incomplete authorization destination` — run directly via `bun test apps/web/src/authorization-resume.test.ts`).

## 11. Gotchas and security boundaries

- **Browser authorization vs. server token exchange**: Receiving an authorization `code` at the browser callback does **not** prove server-side token exchange, PKCE verification, ID token validation, or RP Application Session creation. Cross-check [`OIDCTOKEN`](./oidc-token-exchange.md) and [`CROSSAPP`](./cross-app-sso.md).
- **RP database isolation**: Never start Book Bidding or Read in Peace against their normal development database volumes during isolated verification. Read in Peace's existing `pgdata` volume uses PostgreSQL 16 while its Compose requests PostgreSQL 17.5 (see `docs/improvement.md`).
- **Missing RP = BLOCKED**: If either RP, its isolated database, or its provisioned client is unavailable, report the exact attempted entry point and missing prerequisite as `BLOCKED`; do not claim HTTP-only checks covered RP browser flows.
- **No `/oauth/consent` page**: `auth.ts` configures `consentPage: "/oauth/consent"`, but `apps/web` has no `/oauth/consent` route because `approved-oauth-clients` restricts authorization to clients with `skipConsent === true`.
- **Localhost HTTP is dev-only**: Local HTTP callbacks (`http://localhost:<port>`) are rejected in `NODE_ENV=production` and `TEST_PRODUCTION=true` and do not prove production HTTPS behavior.

## 12. Out-of-scope behavior

- Operator OIDC Client provisioning, retargeting, and disabling (covered in [`OIDCCLIENT`](./oidc-client-management.md)).
- Server-side authorization code exchange, PKCE verification, JWKS, ID token signature/claim validation, and UserInfo assertions (covered in [`OIDCTOKEN`](./oidc-token-exchange.md)).
- Cross-application Central SSO reuse, RP Application Session creation, logout isolation, and RP identity linking (covered in [`CROSSAPP`](./cross-app-sso.md)).
