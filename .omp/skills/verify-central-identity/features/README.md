# Central Identity Verification Feature Map Index

Primary discovery index for `verify-central-identity`. Read this index first, choose the minimum verification level and feature maps that match the change, verify prerequisites before running, and explain your selected coverage.

Domain terminology follows [`GLOSSARY.md`](../../../../GLOSSARY.md): **Central Identity**, **Central SSO Session**, **Application User**, **Application Session**, **Relying Party**, **OIDC Client**, **External Provider**, **Identity Link**, **Provider Link**, **Reviewed Recovery**, and **Authentication Portal**.

## Verification levels

Each level is independently selectable. Do **not** require cross-application Relying Party infrastructure for Level 1 portal-only verification.

1. **Level 1 — Identity and Portal**: `SIGNIN`, `ENROLL`, `RECOV`, `SESS`, `PROFILE`, `PROVLINK`, `INVITE`
2. **Level 2 — OIDC Protocol**: `OIDCAUTH`, `OIDCCLIENT`, `OIDCTOKEN`
3. **Level 3 — Cross-application Integration**: `CROSSAPP`
4. **Level 4 — Operational Readiness**: `PRODREADY`

## Feature registry

| Feature ID | Feature map | Level | Supported verification methods | Required services | External dependencies | Important safety constraints |
| --- | --- | --- | --- | --- | --- | --- |
| `SIGNIN` | [sign-in.md](./sign-in.md) | Level 1: Identity and Portal | Browser (WebKit), HTTP check, Integration test (`auth.test.ts`) | Disposable Central Identity Compose (`db`, `mailpit`, `auth`, `web`, `caddy`) | None for credential checks; External Providers / RPs only for `SIGNIN-05`/`SIGNIN-06` (`BLOCKED` if absent) | Redact test emails; clear forms before error screenshots; never log passwords or cookies; visible provider buttons do not prove configured credentials. |
| `ENROLL` | [enrollment.md](./enrollment.md) | Level 1: Identity and Portal | Browser (WebKit), HTTP check, Integration & Unit tests | Disposable Central Identity Compose + local Mailpit (`:8025`) | None | Use unique `@example.test` identities only; verify Mailpit by a boolean/status result; never inspect Mailpit rows/details or capture recipients, bodies, or links. |
| `RECOV` | [recovery.md](./recovery.md) | Level 1: Identity and Portal | Browser (WebKit), HTTP check, Integration test (`auth.test.ts`) | Disposable Central Identity Compose + local Mailpit (`:8025`) | None | Only reset accounts created by the current run; verify delivery without reading message details; never capture token URLs, fragments, snapshots, or screenshots containing credentials. |
| `SESS` | [session-management.md](./session-management.md) | Level 1: Identity and Portal | Browser (WebKit), Read-only HTTP check, CLI (`disable:central-identity`), Integration test | Disposable Central Identity Compose | None | Never claim Central sign-out terminates existing RP Application Sessions; never record session cookies or `get-session` response bodies. |
| `PROFILE` | [profile-management.md](./profile-management.md) | Level 1: Identity and Portal | Browser (WebKit), HTTP, DB-gated integration tests (`auth.test.ts`) | Disposable Central Identity Compose; Mailpit for email changes | Configured test provider only for provider reauthentication; production deletion is disabled | Never capture profile values, message rows/bodies, one-time links, avatar bytes, passwords, or deletion proofs. The approved-client list is not user consent or an opt-out. |
| `PROVLINK` | [provider-linking.md](./provider-linking.md) | Level 1: Identity and Portal | Unit tests (`provider-proof.test.ts`, `provider-link.test.ts`), HTTP/Browser boundary checks (live provider flows: `BLOCKED`) | None for unit tests; Disposable Compose for `/api/auth/config` & spoofed-hint check | Google/GitHub test OAuth apps for live flows (unavailable locally -> `BLOCKED`) | Never automate External Provider login with real personal credentials; matching email never authorizes linking; unlink API exists but no Portal/CLI control. |
| `INVITE` | [invitation-enrollment.md](./invitation-enrollment.md) | Level 1: Identity and Portal | Unit test (`enrollment-invitation.test.ts`), Disposable production-shaped HTTP check for uninvited rejection (live acceptance/issuance: `BLOCKED`) | None for unit tests; Disposable production-shaped stack for uninvited rejection | None (no invitation issuance CLI; `productionRuntime` requires Resend -> live acceptance `BLOCKED`) | Never use real production invitations or real recipients; do not trigger Resend sends; note `TEST_PRODUCTION=true` disables invitation enforcement. |
| `OIDCAUTH` | [oidc-authorization.md](./oidc-authorization.md) | Level 2: OIDC Protocol | HTTP check, Integration & Unit tests, Browser (with running RP) | Disposable Central Identity Compose (plus provisioned disposable client) | Book Bidding / Read in Peace with isolated DBs for RP-initiated browser flows (`BLOCKED` if absent) | Exact callback matching only; never capture authorize or callback URLs containing `code`, `state`, or `sig`; never run an RP against its normal dev DB volume. |
| `OIDCCLIENT` | [oidc-client-management.md](./oidc-client-management.md) | Level 2: OIDC Protocol | Unit test (`provision-oauth-client.test.ts`), Operator CLI inside disposable `auth` container, HTTP check, Integration test | Disposable Central Identity Compose (`db`, `auth`, `caddy`) | None | Disposable clients and disposable DBs only; never introduce public client registration; suppress and never record one-time `clientSecret` stdout. |
| `OIDCTOKEN` | [oidc-token-exchange.md](./oidc-token-exchange.md) | Level 2: OIDC Protocol | HTTP check (discovery/JWKS/negative auth), Integration test (`auth.test.ts`); unautomated negative & JWKS-crypto assertions: `BLOCKED` | Disposable Central Identity Compose (+ disposable provisioned client & verified user for exchange) | Maintained OIDC/JOSE fixture or RP harness for JWKS signature/nonce/replay assertions (`BLOCKED` if absent) | Distinguish IdP protocol behavior from RP validation; never record client secrets, codes, verifiers, access/refresh/ID tokens, or `Authorization` headers. |
| `CROSSAPP` | [cross-app-sso.md](./cross-app-sso.md) | Level 3: Cross-application Integration | Managed WebKit; documented Book Bidding browser suite (source absent in this workspace; inspect before use) | Central Identity (`:8080`), Book Bidding (`:5173`), Read in Peace (`:3001` / `:3000`) | Sibling repos with isolated DBs and provisioned local clients (`BLOCKED` if absent) | Never claim cross-app SSO passed when only Central Identity ran; never attach RPs to normal dev DB volumes; never capture callback URLs or cookies. |
| `PRODREADY` | [production-readiness.md](./production-readiness.md) | Level 4: Operational Readiness | Unit & guardrail tests (`test`, `test:env`), Synthetic HTTPS smoke (`scripts/identity-compose-smoke.sh`), Cutover rehearsal (`scripts/cutover-rehearsal.sh`), Operator-approved production checks (`BLOCKED` autonomously) | Local Docker for synthetic smoke; operator-controlled prod stack for Tier 3 | `sso-edge`, Resend verified domain, sibling repos for cutover rehearsal, operator approval for Tier 3 | Distinguish Local vs. Synthetic vs. Actual Production; synthetic checks never prove prod DNS/TLS/Resend/backups; never run prod commands or send real emails without explicit operator approval. |

## Feature-selection guide (by changed behavior)

Use these guidelines to choose the minimum relevant feature maps for a change. These are **selection guidelines, not a requirement to execute every related scenario** — pick only the scenarios impacted by the actual change and explain your chosen coverage and any skipped/blocked items.

- **Sign-in form, credential auth, or Portal config changes**: `SIGNIN` + affected `SESS` scenarios; include `PROFILE` when `identityDeletionEnabled` changes.
- **Registration, username validation, or email verification changes**: `ENROLL` + `SIGNIN-01`/`SIGNIN-04` (and `INVITE` if signup hooks or `productionRuntime` gating changed).
- **Password recovery or return-path changes**: `RECOV` + `SESS-06` (session revocation on reset).
- **Session cookie, expiry, sign-out, or identity-disable changes**: `SESS` + `SIGNIN-01` (and `CROSSAPP-06` if RP boundaries are affected).
- **External Provider config, `provider-proof`, `provider-link`, or `recover-identity` changes**: `PROVLINK` + `SIGNIN-05`.
- **Enrollment invitation hook, schema, or production signup policy changes**: `INVITE` + `ENROLL` (dev open-signup parity).
- **OAuth callback, redirect URI, or `relying-party-destination` changes**: `OIDCAUTH`, `OIDCCLIENT` (and `CROSSAPP` when RPs are available).
- **Token issuance, JWKS, PKCE, discovery, or `approved-oauth-clients` changes**: `OIDCTOKEN` + affected `OIDCAUTH` / `CROSSAPP` checks.
- **Cross-app OIDC integration or cookie-prefix changes**: `CROSSAPP` + `OIDCAUTH` / `SESS`.
- **Production Compose, `Dockerfile`, email transport (`email.ts`), health endpoints, OpenAPI gating, or dotenvx scripts changes**: `PRODREADY` + relevant `ENROLL` / `RECOV` Mailpit checks.
- **Profile editing, email changes, avatar, approved claims, or identity deletion**: `PROFILE`; include `SESS` for session-boundary changes and `OIDCTOKEN` for UserInfo or picture-grant behavior.

## Baseline preconditions

- For local browser, HTTP, or disposable CLI checks (Levels 1–2): launch one disposable Compose project using [`../SKILL.md`](../SKILL.md) and keep `RUN_ID` and `PROJECT` in the same Bash shell.
- Run Doctor before browser actions and after any failed drive. Require all five project services (`db`, `mailpit`, `auth`, `web`, `caddy`), expected issuer (`http://localhost:8080/api/auth`), portal `/sign-in`, and exact loopback port bindings (`127.0.0.1:8080` and `127.0.0.1:8025`).
- Do not attach to an existing instance, reuse a database volume, start a second stack, or start an RP against its normal development volume.
- For unit-only checks (`email.test.ts`, `provider-proof.test.ts`, `provision-oauth-client.test.ts`, `enrollment-invitation.test.ts`, `authorization-resume.test.ts`, `provider-link.test.ts`, `tests/pre-commit.test.ts`, `tests/dev.test.ts`), Docker is not required. Note that `enrollment-invitation.test.ts`, `authorization-resume.test.ts`, and `provider-link.test.ts` are currently omitted from `bun run test` and must be invoked directly with `bun test <path>`.
- Keep sanitized evidence in `verification-evidence/$RUN_ID/` (already excluded by root `.gitignore`); teardown must preserve it.

## Verification conventions and reporting

- **Choose the right method**: Use Eval's managed WebKit browser for portal UI flows; use HTTP/CLI/automated test procedures for capabilities without a browser UI (`OIDCCLIENT`, `OIDCTOKEN`, `PRODREADY`, unit-tested `PROVLINK`/`INVITE`). Do not borrow a user browser tab.
- **Avoid duplicate checks**: Cross-reference shared scenarios (e.g., `SIGNIN-01` -> `SESS-01`, `RECOV-03` -> `SESS-06`) instead of re-running identical assertions.
- **Runtime result states**:
  - `PASS`: Expected behavior was demonstrated at runtime.
  - `FAIL`: Actual runtime behavior contradicted expected behavior.
  - `BLOCKED`: Required infrastructure, credentials, test fixture, or operator approval was unavailable.
  - `INCONCLUSIVE`: Execution occurred, but collected evidence was insufficient.
  - `NOT_RUN`: Scenario was intentionally not executed for the current scope.
- **Separate evidence types**: Always report source-code inspection and automated unit/integration test coverage separately from live runtime verification results. Never fabricate runtime `PASS` results from source inspection or historical records.
- **Required report fields per scenario**: Scenario ID, Feature ID, Verification method, Environment, Preconditions, Expected behavior, Actual behavior, Result, Sanitized evidence paths, and Limitations.
- **Strict redaction**: Never record raw passwords, client secrets, authorization codes, access tokens, refresh tokens, ID tokens, session cookies, email verification tokens, password reset tokens, invitation tokens, or sensitive URL query parameters (`token=`, `code=`, `state=`, `sig=`, `oauth_query=`, `invitation=`) in screenshots, snapshots, `proof.txt`, or reports.
