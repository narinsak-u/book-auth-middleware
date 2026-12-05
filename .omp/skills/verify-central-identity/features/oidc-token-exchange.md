# OIDC Token Exchange and Validation (`OIDCTOKEN`)

## 1. Purpose

Verify Central Identity's server-to-server OpenID Connect protocol behavior: OIDC discovery metadata, JWKS publication, confidential-client authorization code exchange, PKCE S256 verification, client authentication (`client_secret_basic`), authorization code replay rejection, ID token signature and claim issuance (`iss`, `aud`, `sub`, `exp`, `nonce`), UserInfo claims, and invalid token rejection.

This feature map explicitly separates **Central Identity (IdP) protocol responsibilities** from **Relying Party (RP) token validation responsibilities**, and identifies where runtime verification is `BLOCKED` due to the absence of a standalone disposable protocol test harness in this repository.

Browser authorization and portal continuation live in [OIDC Authorization](./oidc-authorization.md) (`OIDCAUTH`). Operator client lifecycle lives in [OIDC Client Management](./oidc-client-management.md) (`OIDCCLIENT`). End-to-end RP Application Session handling lives in [Cross-application SSO](./cross-app-sso.md) (`CROSSAPP`).

## 2. Sub-features

- `OIDCTOKEN.discovery-jwks`: Serve accurate OIDC discovery metadata (`/.well-known/openid-configuration`) and public signing keys at `jwks_uri`.
- `OIDCTOKEN.client-auth`: Enforce confidential client authentication (`client_secret_basic`), reject malformed/mismatched Basic headers (`401`), and reject unknown, disabled, or unapproved clients.
- `OIDCTOKEN.code-exchange-pkce`: Exchange a valid single-use authorization code with matching `redirect_uri` and PKCE S256 `code_verifier`, and reject wrong verifiers or replayed codes.
- `OIDCTOKEN.id-token`: Issue a JWT ID token signed by a key published in `jwks_uri` with accurate `iss`, `aud`, `sub`, `exp`, and echoed `nonce` (when requested); document RP-side verification responsibilities.
- `OIDCTOKEN.userinfo`: Return identity claims (`sub`, `email`, etc.) from `userinfo_endpoint` for a valid Bearer access token and reject invalid/missing Bearer tokens.

## 3. User-facing and operator-facing entry points

There is **no browser UI** for server-side token exchange; all entry points are OIDC HTTP protocol endpoints (excluded from local `/docs` OpenAPI):

- Discovery metadata: `GET /api/auth/.well-known/openid-configuration`
- JWKS endpoint: `GET <jwks_uri>` (URL advertised by discovery; backed by Better Auth's `jwt()` plugin and `jwks` table)
- Token endpoint: `POST <token_endpoint>` (`/api/auth/oauth2/token`, `application/x-www-form-urlencoded`, `Authorization: Basic ...`)
- UserInfo endpoint: `GET <userinfo_endpoint>` (`Authorization: Bearer <access_token>`)
- Existing automated integration suite: `TEST_PROVIDER_URL=... bun run --filter @central-identity/server test:integration` (`apps/server/src/auth.test.ts`)

## 4. Preconditions

- **Discovery, JWKS, malformed Basic auth, and unknown-client token rejection (`OIDCTOKEN-01`, `OIDCTOKEN-02` partial)**: Baseline disposable Compose stack with Doctor passed (`http://localhost:8080`). No pre-seeded client or user required.
- **Full token exchange and UserInfo via `auth.test.ts` (`OIDCTOKEN-03`, `OIDCTOKEN-06` partial)**: Running disposable Central Identity stack **plus** a provisioned disposable OIDC Client (`TEST_RP_CLIENT_ID`, `TEST_RP_CLIENT_SECRET`, `TEST_RP_REDIRECT_URI`) and a verified disposable Central Identity (`CENTRAL_IDENTITY_TEST_EMAIL`, `CENTRAL_IDENTITY_TEST_PASSWORD`).
- **Cryptographic JWKS ID token signature verification, `nonce`/`exp` checks, PKCE mismatch, wrong client secret, code replay, and invalid Bearer token rejection (`OIDCTOKEN-04`, `OIDCTOKEN-05`, `OIDCTOKEN-06` negative)**:
  - **Missing verification infrastructure**: This repository does **not** include a standalone disposable protocol test RP or automated OIDC verification fixture that provisions a client/user and exercises JWKS signature verification (via a maintained JOSE/OIDC library), PKCE mismatch, code replay, nonce validation, and invalid Bearer rejection.
  - Do **not** build new test infrastructure or hand-roll JWT crypto verification during documentation-only or standard portal runs; mark unexecuted protocol assertions **BLOCKED** unless executed through an existing verified OIDC client library / RP harness (`CROSSAPP`).

## 5. Business rules

### Party responsibility matrix (IdP vs. RP)

| Protocol assertion | Central Identity (IdP) responsibility | Relying Party (RP) responsibility |
| --- | --- | --- |
| Discovery & JWKS | Advertise exact `issuer` (`${BETTER_AUTH_URL}/api/auth`), `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, and `jwks_uri`; publish matching public signing keys. | Fetch discovery and JWKS over trusted transport (HTTPS in prod/test-prod) using a maintained OIDC client library. |
| Client authentication | `approved-oauth-clients` hook rejects malformed Basic auth (`401 OAuth client credentials are invalid`), mismatched Basic vs. form `client_id` (`401`), and unknown/disabled/`skipConsent !== true` clients (`401 OAuth client is not approved`); Better Auth verifies `client_secret_basic`. | Keep `client_secret` strictly server-side; authenticate at `token_endpoint` using `client_secret_basic` (URL-encoded `client_id:client_secret` in Base64). |
| PKCE S256 | Provisioned clients enforce `require_pkce: true`; Better Auth validates `code_verifier` against the S256 `code_challenge` bound to the authorization code. | Generate per-request random `code_verifier`, send S256 `code_challenge` on authorize, and send `code_verifier` during server-side token exchange. |
| Authorization code & `redirect_uri` | Bind authorization code to client, exact `redirect_uri`, user, scopes, PKCE challenge, and short lifetime; reject replayed or mismatched codes. | Validate callback `state` before token exchange; pass exact registered `redirect_uri` to `token_endpoint`. |
| ID token signature & claims | Sign JWT ID token with active JWKS private key; populate accurate `iss`, `aud` (client ID), `sub` (Central Identity user ID), `exp`, `iat`, and `nonce` (when sent). | **Must** cryptographically verify JWT signature against `jwks_uri` and validate `iss`, `aud`, `exp`, and `nonce` using a maintained OIDC client library before trusting `sub`. |
| UserInfo & Bearer tokens | Return user claims (`sub`, `email`, etc.) for a valid Bearer access token; reject missing, malformed, expired, or invalid Bearer tokens (`401`). | Send access token only via `Authorization: Bearer` from RP server; confirm UserInfo `sub` matches ID token `sub`. |

### Implementation-specific rules

- **Issuer format**: Always `${BETTER_AUTH_URL}/api/auth` (e.g., `http://localhost:8080/api/auth` in local dev, `https://<AUTH_DOMAIN>/api/auth` in production/test-production).
- **Scopes**: `oauthProvider` configures `scopes: ["openid", "email", "profile"]`, and provisioned clients request `grant_types: ["authorization_code"]`, `response_types: ["code"]`, `token_endpoint_auth_method: "client_secret_basic"`, `require_pkce: true`.
- **Disabled client during pending exchange**: Disabling a client via `disable:client` immediately blocks token exchange even for an authorization code issued moments before disabling (`auth.test.ts` lines 435–467).

## 6. Verification procedures

### Protocol HTTP & existing integration test procedure (Level 2)

1. **Discovery & JWKS (`OIDCTOKEN-01`)**:
   - `GET http://localhost:8080/api/auth/.well-known/openid-configuration`: verify HTTP `200`, `issuer === "http://localhost:8080/api/auth"`, and non-empty `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, and `jwks_uri`.
   - `GET <jwks_uri>`: verify HTTP `200` and JSON contains a `keys` array with public JWK entries (`kty`, `kid`, no private key fields such as `d`).
2. **Client authentication negative checks (`OIDCTOKEN-02`)**:
   - Run `TEST_PROVIDER_URL=http://localhost:8080 bun run --filter @central-identity/server test:integration` (executes `rejects unknown OAuth clients at public authorization and token endpoints` and `rejects malformed Basic token credentials as an authentication error` without requiring seeded clients/users).
   - Verify unknown client returns `401` (`not approved`) and malformed `Authorization: Basic !!!` returns `401` (`OAuth client credentials are invalid`).
3. **Approved code exchange & UserInfo via `auth.test.ts` (`OIDCTOKEN-03`, `OIDCTOKEN-06` positive)**:
   - Only when a disposable client and verified disposable user are provisioned in the disposable Compose stack: export `TEST_PROVIDER_URL`, `TEST_RP_CLIENT_ID`, `TEST_RP_CLIENT_SECRET`, `TEST_RP_REDIRECT_URI`, `CENTRAL_IDENTITY_TEST_EMAIL`, and `CENTRAL_IDENTITY_TEST_PASSWORD` in shell memory (never written to files or logs) and run `bun run --filter @central-identity/server test:integration`.
   - Confirm `completes approved OAuth authorization and Basic token exchange without consent` passes (verifies `token` `200`, decoded `id_token` `iss`/`aud`/`sub`, and `userinfo` `200` `sub`/`email`).
   - Unset secret environment variables immediately after the test.
4. **Unautomated protocol assertions (`OIDCTOKEN-04`, `OIDCTOKEN-05`, `OIDCTOKEN-06` negative)**:
   - Note explicitly that `apps/server/src/auth.test.ts` decodes `id_token` via `atob` and does **not** verify the JWKS cryptographic signature, `exp`, `nonce`, PKCE `code_verifier` mismatch, wrong client secret, authorization code replay, or invalid Bearer token rejection at `userinfo_endpoint`.
   - Unless an existing RP integration harness (e.g., Book Bidding / Read in Peace with a maintained OIDC library) or a future protocol fixture exercises them, mark those specific runtime assertions **BLOCKED** and recommend adding a disposable protocol test suite as a follow-up task.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `OIDCTOKEN-01` | Doctor passed on disposable stack. | Fetch `GET /api/auth/.well-known/openid-configuration` and `GET <jwks_uri>`. | Discovery returns `200` with exact `issuer` and endpoints; JWKS returns `200` with public signing keys only (no private key material). | Manual HTTP checks; existing automated test is partial | Sanitized discovery endpoint list, issuer equality boolean, JWKS key count/`alg`/`kty` summary in `proof.txt`. | `auth.test.ts` checks discovery status, issuer, and readiness only; it does not assert advertised endpoint fields or fetch JWKS. |
| `OIDCTOKEN-02` | Doctor passed (plus disposable disabled client for disabled check). | Call `POST <token_endpoint>` with (a) malformed `Basic` header, (b) mismatched Basic vs. form `client_id`, (c) unknown `client_id`, or (d) disabled/unapproved `client_id`. | Server rejects with `401` (`OAuth client credentials are invalid` for malformed/mismatched Basic; `OAuth client is not approved` for unknown/disabled/unapproved clients). | Automated integration test (`auth.test.ts`) / HTTP check | Sanitized test pass note and HTTP `401` assertions in `proof.txt`. | Wrong client secret for an enabled client is handled by Better Auth after the hook and is not yet asserted in `auth.test.ts`. |
| `OIDCTOKEN-03` | Disposable stack with provisioned client + verified disposable identity (env vars supplied to `auth.test.ts`). | Complete PKCE S256 authorization and exchange code at `POST <token_endpoint>` with `client_secret_basic` and `code_verifier`. | Token endpoint returns `200` with `access_token` and `id_token`; ID token `iss`, `aud`, and `sub` match discovery issuer, client ID, and authenticated user ID. | Automated integration test (`auth.test.ts`) | Sanitized integration test pass summary in `proof.txt` (zero tokens/secrets recorded). | **BLOCKED** without disposable client + user prerequisites; `auth.test.ts` checks decoded claims only (not cryptographic signature). |
| `OIDCTOKEN-04` | Disposable protocol test fixture or RP test harness exercising negative token exchange cases. | Attempt token exchange with (a) wrong PKCE `code_verifier`, (b) wrong `client_secret`, (c) mismatched `redirect_uri`, or (d) replayed authorization code after successful exchange. | IdP rejects every negative exchange (`400`/`401`); replayed authorization code cannot mint a second set of tokens. | **BLOCKED** (missing automated protocol fixture in this repo) | `proof.txt` marking `BLOCKED` and citing missing disposable protocol test harness. | Not covered in `apps/server/src/auth.test.ts`; do not fabricate runtime results from Better Auth assumptions. |
| `OIDCTOKEN-05` | Disposable protocol test fixture or RP using a maintained OIDC/JOSE library. | Verify `id_token` cryptographic signature against `jwks_uri`, plus `iss`, `aud`, `exp` (in future), and echoed `nonce` (when requested). | Signature validates against published JWK (`kid`); `iss`, `aud`, `exp`, and `nonce` match expected values; tampered/wrong-aud/expired tokens are rejected by RP. | **BLOCKED** in IdP-only checkout (requires maintained OIDC client / JOSE fixture or RP verification) | `proof.txt` marking `BLOCKED` and separating IdP issuance from RP validation. | `auth.test.ts` uses `atob` on payload without cryptographic verification and does not send/assert `nonce` or `exp`. |
| `OIDCTOKEN-06` | `OIDCTOKEN-03` access token (positive); Doctor passed (negative). | Call `GET <userinfo_endpoint>` with (a) valid Bearer `access_token` and (b) missing or invalid Bearer token (`Bearer invalid-token`). | Valid Bearer returns `200` with `sub` and `email` matching authenticated identity; invalid/missing Bearer is rejected (`401`). | Automated integration test (positive) + HTTP check (negative) | Sanitized HTTP status (`200` / `401`) and claim-match boolean in `proof.txt` (never record token or email). | Positive check is **BLOCKED** without a provisioned client + verified user. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`OIDCTOKEN`), verification method, environment, preconditions, expected vs. actual behavior, result state (`PASS`, `FAIL`, `BLOCKED`, `INCONCLUSIVE`, or `NOT_RUN`), sanitized evidence paths, and limitations.
- Record only boolean assertions, HTTP status codes, query-free endpoint paths, and non-secret metadata (e.g., `issuer` string, JWK `kty`/`alg`).
- **Strictly excluded from all evidence**: `client_secret`, `Authorization: Basic` headers, `Authorization: Bearer` headers, authorization codes, `code_verifier`, `access_token`, `refresh_token`, `id_token` (raw JWT), `session_token` cookies, and user emails/PII.

## 9. Related implementation files

- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`jwt()`, `approved-oauth-clients` hook, `oauthProvider()` plugin)
- [apps/server/src/provision-oauth-client.ts](../../../../apps/server/src/provision-oauth-client.ts) (`token_endpoint_auth_method: "client_secret_basic"`, `require_pkce: true`, `grant_types: ["authorization_code"]`, `scope: "openid email profile"`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`jwks`, `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`keeps public OIDC discovery and readiness available` checks HTTP status, issuer equality, and readiness only; it does not fetch JWKS or assert endpoint fields; `rejects unknown OAuth clients at public authorization and token endpoints`, `rejects unapproved OAuth clients at public authorization and token endpoints`, `rejects malformed Basic token credentials as an authentication error`, `completes approved OAuth authorization and Basic token exchange without consent`, `disabling one client rejects old and new OIDC requests without ending the Central SSO Session or affecting another client`). The positive exchange test is gated by disposable client and verified-user environment variables.

## 11. Gotchas and security boundaries

- **Do not confuse IdP issuance with RP validation**: Even when Central Identity issues a valid ID token, RP security depends on each Relying Party validating the signature against `jwks_uri`, plus `iss`, `aud`, `exp`, `nonce`, and `state` using a maintained OIDC library.
- **Gap in `auth.test.ts`**: `auth.test.ts` base64-decodes the ID token payload with `atob()` rather than cryptographically verifying the JWT signature against `jwks_uri`, and omits negative tests for wrong PKCE verifier, wrong client secret, code replay, nonce echoing, and invalid UserInfo Bearer tokens. Report these gaps transparently as follow-up work.
- **Confidential clients over HTTP in dev**: Development clients with `http://localhost:<port>` callbacks are stored as `application_type: "native"` in Better Auth, but still require backend `client_secret_basic` and PKCE at `/api/auth/oauth2/token`. Never expose `client_secret` to browser code.
- **No raw tokens in evidence**: Never write `code`, `access_token`, `refresh_token`, or `id_token` to `proof.txt`, snapshots, or terminal summaries.

## 12. Out-of-scope behavior

- Building a new disposable OIDC test RP or protocol CLI (explicitly out of scope for documentation; document as a follow-up task).
- Browser portal sign-in and authorization continuation (covered in [`OIDCAUTH`](./oidc-authorization.md)).
- RP Application Session creation and local Identity Link mapping (covered in [`CROSSAPP`](./cross-app-sso.md)).
- OAuth 2.0 refresh token rotation or `client_credentials` grant flows (provisioned clients use `grant_types: ["authorization_code"]` only).
