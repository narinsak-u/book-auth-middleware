# OIDC Client Management (`OIDCCLIENT`)

## 1. Purpose

Verify Central Identity's operator-controlled OIDC Client lifecycle: provisioning confidential OIDC Clients via CLI, enforcing exact callback URI validation, handling repeated provisioning calls, retargeting first-party callbacks without rotating secrets, disabling OIDC Clients, and rejecting unknown/disabled/unapproved clients while ensuring no public client registration endpoint is exposed.

## 2. Sub-features

- `OIDCCLIENT.provision`: Provision a detached confidential OIDC Client (`provision:client`, `provision:bidding`, `provision:reading`) with one sign-in callback and optional same-origin recovery callback.
- `OIDCCLIENT.callback-validation`: Enforce `validateOAuthRedirectURIs()` rules (1–2 unique exact callbacks on a single origin, HTTPS required except `http://localhost:<port>` in local dev, no query/fragment/userinfo).
- `OIDCCLIENT.duplicate-provision`: Verify repeated provisioning creates a distinct new client ID and secret rather than mutating or deduplicating an existing client.
- `OIDCCLIENT.retarget`: Update callbacks and `applicationType` of an existing detached `Book Bidding` or `Read in Peace` client via `retarget:oauth-client` without changing its client ID or secret.
- `OIDCCLIENT.disable`: Disable an OIDC Client via `disable:client <client-id>` so pending code exchanges and new authorization requests are rejected without ending Central SSO Sessions or affecting other clients.
- `OIDCCLIENT.no-public-registration`: Confirm no public OAuth dynamic client registration endpoint is enabled (`clientPrivileges` requires `OIDC_CLIENT_PROVISIONING === "true"`).

## 3. User-facing and operator-facing entry points

There is **no browser UI** for OIDC Client management; all operations are operator CLI commands executed against the Central Identity server workspace / container:

- Provision generic disposable client (server workspace script; not aliased in root `package.json`):
  - `bun run --filter @central-identity/server provision:client <client-name> <email-prefix> <sign-in-callback> [recovery-callback]`
- Provision first-party RPs (root or server scripts):
  - `bun run provision:bidding`
  - `bun run provision:reading`
- Retarget first-party RP callbacks (root or server script):
  - `BIDDING_OIDC_CLIENT_ID=<id> OIDC_SIGN_IN_REDIRECT_URI=<uri> OIDC_RECOVERY_REDIRECT_URI=<uri> bun run retarget:oauth-client bidding`
  - `READING_OIDC_CLIENT_ID=<id> OIDC_SIGN_IN_REDIRECT_URI=<uri> OIDC_RECOVERY_REDIRECT_URI=<uri> bun run retarget:oauth-client reading`
- Disable an OIDC Client (server workspace script; not aliased in root `package.json`):
  - `bun run --filter @central-identity/server disable:client <client-id>`
- Observable HTTP endpoints reflecting client state:
  - `GET /api/auth/relying-party-destination?client_id=<id>&redirect_uri=<uri>`
  - `GET /api/auth/oauth2/authorize`
  - `POST /api/auth/oauth2/token`

## 4. Preconditions

- **Unit tests (no database required)**: `bun test apps/server/src/provision-oauth-client.test.ts` (included in `bun run test`).
- **Live CLI + HTTP verification**: Baseline disposable Compose stack (`PROJECT="ci-verify-$RUN_ID"`) launched and verified with Doctor per [`../SKILL.md`](../SKILL.md). Execute all provisioning, retargeting, and disabling commands **inside that disposable stack's `auth` container** (e.g., `compose exec auth ...`) against its disposable database — **never** against a shared development or production database!
- For `OIDCCLIENT-04` (`retarget:oauth-client` integration test in `auth.test.ts`): requires dedicated `TEST_RETARGET_*` environment variables pointing to a separate disposable database (`TEST_RETARGET_DATABASE_URL !== DATABASE_URL`).

## 5. Business rules

- **No public registration**: `oauthProvider.clientPrivileges` allows `action === "create"` **only** when `process.env.OIDC_CLIENT_PROVISIONING === "true"`. That environment variable is unset in normal runtime (`compose.yaml`, `compose.identity.production.yaml`, `compose.test-production.yaml`) and set only transiently inside `provisionOAuthClient()`.
- **Callback validation (`validateOAuthRedirectURIs` & `allowedOAuthCallback`)**:
  - Requires `1` sign-in callback and at most `1` recovery callback (`1`–`2` URIs total).
  - URIs must be unique, share the exact same `origin`, and contain no query string (`?`), fragment (`#`), username, or password (`url.origin + url.pathname === uri`).
  - Allowed protocols: `https:` always; `http://localhost` with an optional port **only** when `NODE_ENV !== "production"` and `TEST_PRODUCTION !== "true"`. The validator rejects `127.0.0.1`, other `*.localhost` hosts, non-localhost HTTP, and HTTP callbacks in production/test-production. It does not require an explicit localhost port.
- **Provisioned client configuration (`provisionOAuthClient`)**:
  - Creates a temporary verified user, signs in internally to obtain an admin session, calls `auth.api.adminCreateOAuthClient`, detaches the client (`userId = null`), and deletes the temporary user, accounts, and sessions in `finally`.
  - Sets `token_endpoint_auth_method: "client_secret_basic"`, authorization-code grant, code response, PKCE, and no client-secret expiry. Generic `provision:client` takes scopes and claims from `OIDC_CLIENT_SCOPES` and `OIDC_CLIENT_USERINFO_CLAIMS`; scopes default to `openid`, and claims default to empty. Only `openid`, `email`, and `profile` scopes and claims allowed by those scopes are accepted.
  - Prints `{ clientId, clientSecret, redirectURIs }` one-time to stdout. **Never save or print `clientSecret` into verification evidence or reports.**
- **Duplicate provisioning behavior**: Calling `provision:client`, `provision:bidding`, or `provision:reading` again creates a brand-new `oauth_client` row with a new `clientId` and `clientSecret`; it does **not** deduplicate by `name` or modify existing clients.
- **Callback retargeting (`retarget-oauth-client.ts`)**:
  - Restricted strictly to target `bidding` (`Book Bidding`) or `reading` (`Read in Peace`).
  - Requires matching configured `BIDDING_OIDC_CLIENT_ID` or `READING_OIDC_CLIENT_ID` and both `OIDC_SIGN_IN_REDIRECT_URI` and `OIDC_RECOVERY_REDIRECT_URI` (validated via `validateOAuthRedirectURIs`).
  - Rejects unknown client IDs, clients whose `name` does not match, or non-detached clients (`userId !== null`).
  - Updates `redirectUris` and `applicationType` in place while preserving `clientId` and `clientSecret`.
- **Client disabling (`disable-client.ts`)**:
  - Fails with non-zero exit if `clientId` is not found.
  - Sets `oauth_client.disabled = true`, keeping the registration and credentials in the database.
  - Immediately causes `/api/auth/oauth2/authorize`, `/api/auth/oauth2/token` (including pending authorization codes issued before disabling), and `/api/auth/relying-party-destination` to reject the disabled client (`401 not approved` / `400 { destination: null }`).
  - Does **not** end existing Central SSO Sessions, does **not** affect other enabled OIDC Clients, and does **not** revoke existing RP Application Sessions or already-issued tokens.
- **Unsupported client lifecycle operations**: No CLI exists to retarget arbitrary non-Bidding/Reading clients, rotate a client secret, re-enable a disabled client, delete a client, or list clients.

## 6. Verification procedures

### Automated unit test procedure

1. Run `bun test apps/server/src/provision-oauth-client.test.ts` to verify exact callback validation, including dev-only localhost HTTP, and rejection of production HTTP, `127.0.0.1`, `*.localhost`, duplicates, more than two callbacks, cross-origin pairs, queries, fragments, and embedded credentials. Source validation accepts `http://localhost` with or without an explicit port; the test suite's coverage should be read separately from this source rule.

### Disposable CLI + HTTP procedure (Level 2 — inside disposable Compose project)

1. Confirm Doctor passed for the disposable Compose project (`$PROJECT`). Never run these commands against the shared development database.
2. **Provision disposable client (`OIDCCLIENT-01`)**: Run inside the disposable `auth` container without echoing stdout to logs/reports (capture in memory and discard `clientSecret` after extracting `clientId` or keep secret strictly in shell/memory for token tests):
   - `compose exec -T auth bun run --filter @central-identity/server provision:client "Disposable Verify RP" "verify-rp" "http://localhost:5911/api/auth/callback/central-identity" "http://localhost:5911/api/identity-recovery/callback"` (or `provision:bidding` for retargeting tests).
   - Verify `GET http://localhost:8080/api/auth/relying-party-destination?client_id=<id>&redirect_uri=http://localhost:5911/api/auth/callback/central-identity` returns `200 { "destination": "http://localhost:5911" }`.
3. **Callback validation negative check (`OIDCCLIENT-02`)**: Invoke `provision:client` with an invalid callback (e.g., `http://127.0.0.1:5911/callback` or mismatched origins) and confirm non-zero exit with validation error and no client created.
4. **Duplicate provisioning check (`OIDCCLIENT-03`)**: Provision a second disposable client with the same name and callback in the disposable DB; confirm it succeeds with a **different** `clientId` and that the first client remains valid at `/api/auth/relying-party-destination`.
5. **Retargeting check (`OIDCCLIENT-04`)**: Provision a disposable `Book Bidding` client via `compose exec -T auth bun run provision:bidding`, then run `compose exec -T -e BIDDING_OIDC_CLIENT_ID=<id> -e OIDC_SIGN_IN_REDIRECT_URI=https://retarget.example.test/api/auth/callback/central-identity -e OIDC_RECOVERY_REDIRECT_URI=https://retarget.example.test/api/identity-recovery/callback auth bun run retarget:oauth-client bidding`. Confirm:
   - New callbacks return `200 { "destination": "https://retarget.example.test" }` at `/api/auth/relying-party-destination`.
   - Old callbacks return `400 { "destination": null }`.
   - Existing client credentials still authenticate at `/api/auth/oauth2/token` (returning `400 invalid_grant` for a dummy code rather than `401`).
   - Invalid retarget (e.g., cross-origin callbacks or wrong client ID) exits non-zero and leaves registered callbacks unchanged.
6. **Client disabling check (`OIDCCLIENT-05`)**: Run `compose exec -T auth bun run --filter @central-identity/server disable:client <disposable-client-id>`. Confirm:
   - Disabling an unknown client ID exits non-zero.
   - Disabling the disposable client exits `0`.
   - `GET /api/auth/relying-party-destination` returns `400 { "destination": null }`.
   - `GET /api/auth/oauth2/authorize` and `POST /api/auth/oauth2/token` (including with a previously issued authorization code) return `401` (`not approved`).
   - An active Central SSO Session (`GET /api/auth/get-session`) and a second enabled disposable client remain unaffected.
7. **Public registration rejection (`OIDCCLIENT-06`)**: Verify an unauthenticated or ordinary-user request to Better Auth's client-creation endpoint (`POST /api/auth/oauth2/register`) is rejected (`>= 400`), confirming no public registration is exposed.

## 7. Positive and negative scenarios

| --- | --- | --- | --- | --- | --- | --- |
| `OIDCCLIENT-01` | Doctor passed on disposable Compose stack. | Provision a disposable client with `provision:client` (or `provision:bidding`/`provision:reading`), then query `/api/auth/relying-party-destination`. | CLI exits `0`, returns `clientId`, `clientSecret`, and `redirectURIs`, cleans up its temporary user, and `/api/auth/relying-party-destination` returns `200` with the exact origin. | CLI + HTTP check | Sanitized `proof.txt` noting CLI exit `0`, redacted `clientId` check, and HTTP `200` origin match (never record `clientSecret`). | CLI prints `clientSecret` to stdout; operator/agent must suppress or discard stdout from logs and evidence. |
| `OIDCCLIENT-02` | Local repo checkout (`provision-oauth-client.test.ts`) or disposable stack. | Validate invalid callbacks (HTTP in production, `127.0.0.1`, `*.localhost`, duplicates, 3 URIs, cross-origin, query/fragment/credentials). | Validation throws and CLI exits non-zero without creating a client. | Unit test + CLI negative check | Unit test pass output and sanitized CLI non-zero exit note in `proof.txt`. | None. |
| `OIDCCLIENT-03` | Disposable stack with `OIDCCLIENT-01` provisioned. | Run provisioning a second time with the same client name and callback. | Second invocation exits `0` with a new distinct `clientId` and `clientSecret`; first client remains active and unchanged. | CLI + HTTP check | `proof.txt` confirming two distinct IDs and both accepted at `/api/auth/relying-party-destination` (no secrets recorded). | Repeated provisioning duplicates registrations; operators must use `retarget:oauth-client` to update callbacks. |
| `OIDCCLIENT-04` | Disposable stack with provisioned `Book Bidding` or `Read in Peace` client (or `TEST_RETARGET_*` integration test). | Retarget callbacks via `retarget:oauth-client <bidding|reading>`, test valid + cross-origin invalid retarget + wrong client ID. | Valid retarget updates `redirectUris` and `applicationType` without changing secret (`token` endpoint returns `400 invalid_grant` instead of `401`); old callbacks return `400`; invalid retargets exit non-zero and preserve callbacks. | CLI + HTTP check / Automated integration test (`auth.test.ts`) | Sanitized exit codes and HTTP status notes (`200`/`400`) in `proof.txt`. | Retarget CLI supports only `bidding` and `reading` detached clients, not arbitrary `provision:client` names. |
| `OIDCCLIENT-05` | Disposable stack with two provisioned clients (or `TEST_DISABLE_RP_*` integration test). | Run `disable:client` on an unknown ID, then on Client A; test authorize, pending-code token exchange, `relying-party-destination`, Central SSO Session, and Client B. | Unknown ID exits non-zero; disabling Client A exits `0`, rejects Client A's pending code and new authorize/destination calls (`401 not approved` / `400`), leaves Central SSO Session active and Client B working. | CLI + HTTP check / Automated integration test (`auth.test.ts`) | Sanitized exit codes and HTTP statuses in `proof.txt` (no secrets/codes/cookies). | Re-enabling a disabled client has no CLI; existing RP Application Sessions are unaffected. |
| `OIDCCLIENT-06` | Doctor passed on disposable stack. | Attempt `POST /api/auth/oauth2/register` without `OIDC_CLIENT_PROVISIONING=true`. | Public registration is rejected (`>= 400`); no OIDC Client is created. | HTTP check | Sanitized method, path, and HTTP `4xx` status in `proof.txt`. | None. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`OIDCCLIENT`), method, environment, preconditions, expected vs. actual behavior, result state, sanitized paths, and limitations.
- Record CLI exit codes, HTTP methods, query-free paths, and HTTP status codes only.
- **Strictly excluded from all evidence**: `clientSecret` (one-time CLI stdout must never be pasted into reports or saved to disk), `Authorization: Basic` headers, authorization codes, and session cookies.

## 9. Related implementation files

- [apps/server/src/provision-oauth-client.ts](../../../../apps/server/src/provision-oauth-client.ts) (`allowedOAuthCallback`, `validateOAuthRedirectURIs`, `provisionOAuthClient`)
- [apps/server/src/provision-client.ts](../../../../apps/server/src/provision-client.ts) (generic CLI approval defaults: `OIDC_CLIENT_SCOPES` defaults to `openid`; `OIDC_CLIENT_USERINFO_CLAIMS` defaults to empty)
- [apps/server/src/provision-bidding.ts](../../../../apps/server/src/provision-bidding.ts)
- [apps/server/src/provision-reading.ts](../../../../apps/server/src/provision-reading.ts)
- [apps/server/src/retarget-oauth-client.ts](../../../../apps/server/src/retarget-oauth-client.ts)
- [apps/server/src/disable-client.ts](../../../../apps/server/src/disable-client.ts)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`approved-oauth-clients` hook, `oauthProvider.clientPrivileges`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`GET /api/auth/relying-party-destination`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`oauthClient` table)

## 10. Related automated tests

- [apps/server/src/provision-oauth-client.test.ts](../../../../apps/server/src/provision-oauth-client.test.ts) (unit tests for `validateOAuthRedirectURIs`; included in `bun run test`).
- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`rejects unknown OAuth clients at public authorization and token endpoints`, `rejects unapproved OAuth clients at public authorization and token endpoints`, `disabling one client rejects old and new OIDC requests...`, `OAuth client retarget integration`).

## 11. Gotchas and security boundaries

- **Disposable databases only**: Always run client-management verification inside a disposable Compose project (`ci-verify-$RUN_ID`). Never mutate the persistent development or production database.
- **One-time secret exposure**: `provisionOAuthClient` prints `clientSecret` to stdout as JSON. Redirect or parse stdout in memory only; never echo, log, or save `clientSecret` into `verification-evidence/`.
- **Workspace script discrepancy**: `provision:client` and `disable:client` exist in `apps/server/package.json` but are not aliased in root `package.json`; invoke them with `bun run --filter @central-identity/server ...`.
- **Better Auth `native` classification**: Development `http://localhost:<port>` clients are stored with `application_type: "native"` because Better Auth rejects HTTP loopback URLs for `"web"` clients; they remain server-side confidential clients authenticating with `client_secret_basic` and PKCE.
- **Retargeting scope**: `retarget-oauth-client.ts` only permits targets `bidding` and `reading` and requires both `OIDC_SIGN_IN_REDIRECT_URI` and `OIDC_RECOVERY_REDIRECT_URI`.

## 12. Out-of-scope behavior

- Client secret rotation, client re-enabling, client deletion, client listing, and generic non-Bidding/Reading client retargeting (unsupported in the current codebase).
- Public / dynamic OAuth client registration (intentionally disallowed).
- OIDC authorization and token exchange protocol flows (covered in [`OIDCAUTH`](./oidc-authorization.md) and [`OIDCTOKEN`](./oidc-token-exchange.md)).
