# Operational and Production Readiness (`PRODREADY`)

## 1. Purpose

Verify Central Identity's operational and production readiness across three strictly separated verification tiers:

1. **Local verification**: Unit tests, pre-commit secret-encryption guardrails, and development config checks (`compose.yaml`, Mailpit `:8025`).
2. **Synthetic production-like verification**: Disposable standalone production-shaped HTTPS smoke (`scripts/identity-compose-smoke.sh`), isolated `test-production` checks (`compose.test-production.yaml`, Mailpit `:8026`, OpenAPI disabled), and synthetic cutover/rollback rehearsal (`scripts/cutover-rehearsal.sh`).
3. **Actual production verification** (**operator-controlled only — requires explicit operator approval and NEVER runs autonomously**): Protected dotenvx configuration validation, Resend domain verification (SPF/DKIM/DMARC), database backup/restore readiness, `sso-edge` public health/issuer checks, controlled live verification & password-reset email delivery gate, and rollback readiness.

**Synthetic checks must NEVER be treated as proof of production DNS, TLS, Resend email delivery, backups, or operational readiness.**

## 2. Sub-features

- `PRODREADY.config-validation`: Verify startup fail-fast validation of required production environment variables, `BETTER_AUTH_URL === https://${AUTH_DOMAIN}`, `EMAIL_PROVIDER=resend` (rejecting Mailpit/SMTP in real production), external DB volume enforcement, OpenAPI disabled outside explicit local dev, and encrypted dotenvx pre-commit protections.
- `PRODREADY.health-and-migrations`: Verify `/health/live`, `/health/ready` (`200 ready` vs. `503 not_ready` when PostgreSQL is unavailable), and automatic `bun run db:migrate` startup sequence in `Dockerfile`.
- `PRODREADY.synthetic-smoke`: Execute `./scripts/identity-compose-smoke.sh` against a disposable production-shaped Compose stack with synthetic Resend config and loopback HTTPS Caddy to verify migrations, `/health/ready`, exact OIDC discovery `issuer`, and `/sign-in` without sending email.
- `PRODREADY.production-enrollment-policy`: Verify production-like enrollment gating (`INVITE`), OpenAPI removal (`/docs` and `/docs/json` return `404`), secure cookie attributes, and HTTPS-only OAuth callback enforcement.
- `PRODREADY.email-readiness`: Distinguish unit-tested Mailpit vs. Resend provider selection (`email.test.ts`), synthetic zero-send startup checks, and the mandatory operator-controlled live Resend verification + password-reset email gate before production cutover.
- `PRODREADY.deployment-backup-rollback`: Document operator preflight, backup/restore verification, external `IDENTITY_DB_VOLUME` single-owner rule, `scripts/cutover-rehearsal.sh` synthetic cutover/rollback rehearsal, and production rollback procedure (`docs/deployment.md`).

## 3. User-facing and operator-facing entry points

- Health & metadata HTTP endpoints:
  - `GET /health/live` -> `200 { "status": "live" }` (process liveness; does not check PostgreSQL)
  - `GET /health/ready` -> `200 { "status": "ready" }` or `503 { "status": "not_ready" }` (executes `select 1` against PostgreSQL)
  - `GET /api/auth/.well-known/openid-configuration` -> verify `.issuer == "https://${AUTH_DOMAIN}/api/auth"`
  - `GET /sign-in` -> `200` (portal readiness)
  - `GET /docs` and `GET /docs/json` -> `404` in production and `test-production` (enabled **only** when `NODE_ENV=development && LOCAL_DEVELOPMENT=true && TEST_PRODUCTION!==true`)
- Automated unit & guardrail tests:
  - `bun run test` (runs `apps/server` unit tests including `email.test.ts` and `provision-oauth-client.test.ts`)
  - `bun run test:env` (runs `tests/pre-commit.test.ts` and `tests/dev.test.ts`)
  - `bun test apps/server/src/enrollment-invitation.test.ts` (direct invocation; omitted from `apps/server/package.json`)
- Synthetic production-like scripts:
  - `./scripts/identity-compose-smoke.sh` (disposable standalone production-shaped HTTPS smoke; sends no email)
  - `bun run dev:prod` (isolated `test-production` profile on `https://auth-test.localhost:8081` with Mailpit on `127.0.0.1:8026`)
  - `./scripts/cutover-rehearsal.sh` (multi-repo synthetic cutover, backup/restore, and rollback rehearsal)
- Operator-controlled production commands (in [`docs/deployment.md`](../../../../docs/deployment.md) — **require explicit operator approval; never run autonomously**):
  - `bunx dotenvx run --strict --overload -f .env.identity.production -fk .env.keys -- docker compose --env-file /dev/null -f compose.identity.production.yaml config --quiet`
  - `bunx dotenvx run --strict --overload -f .env.identity.production -fk .env.keys -- docker compose --env-file /dev/null -f compose.identity.production.yaml build`
  - `git check-ignore .env.identity.production .env.keys`

## 4. Preconditions

- **Tier 1 (Local verification)**: Bun `1.4.2` (or compatible) and repository checkout. No Docker or secrets required for `bun run test` / `bun run test:env`.
- **Tier 2 — Synthetic standalone smoke (`PRODREADY-03`)**: Local Docker daemon (`unix://` socket), Node.js, `curl`, and free ephemeral loopback ports (`identity-compose-smoke.sh` allocates random free loopback ports and creates/removes its own disposable external volume and Caddy container).
- **Tier 2 — Isolated `test-production` (`PRODREADY-04`)**: Encrypted `.env.test-production` + `.env.test-production.keys`, free loopback ports `8081` and `8026`, separate test-production OAuth/OIDC credentials, and local CA trust.
- **Tier 2 — Synthetic cutover rehearsal (`PRODREADY-07`)**: Sibling checkouts (`READING_REPO_PATH`, `EDGE_REPO_PATH`, `BIDDING_REPO_PATH`, `LEGACY_PROVIDER_CHECKOUT`), synthetic PostgreSQL 17.5 source containers in `proof`/`synthetic` Compose projects, running synthetic edge on `127.0.0.1:15443`, mode-`0600` test-user JSON file, trusted synthetic CA, and explicit `CUTOVER_ACK_STOP_EDGE`.
- **Tier 3 — Actual production verification (`PRODREADY-06`, `PRODREADY-08`)**: **Explicit operator approval**, maintenance window, verified Resend domain (SPF/DKIM/DMARC), protected `.env.identity.production` + `.env.keys`, verified database backup & restore path, approved internal test account/mailbox, and coordinated `sso-edge` operator. **Always `BLOCKED` / `NOT_RUN` in autonomous verification.**

## 5. Business rules

- **Startup fail-fast production config (`apps/server/src/auth.ts` & `apps/server/src/email.ts`)**:
  - When `NODE_ENV === "production"`, startup requires `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `AUTH_DOMAIN`, `DATABASE_URL`, and enforces `BETTER_AUTH_URL === "https://" + AUTH_DOMAIN`.
  - When `productionRuntime === true` (`NODE_ENV === "production"` and `TEST_PRODUCTION !== "true"`):
    - `EMAIL_PROVIDER` **must** be `"resend"`; missing `EMAIL_PROVIDER`, `"mailpit"`, `"smtp"`, missing `RESEND_API_KEY`, or missing `EMAIL_FROM` throws at startup.
    - Resend transport sends one attempt via official `resend` SDK, checks both `{ error }` and thrown exceptions, never retries, and sanitizes failures to `"Email delivery failed"`.
    - External providers (`google`, `github`) and account linking are disabled (`oauthEnabled === false`).
    - Credential signup requires a valid single-use `enrollment_invitation` (`INVITE`).
    - Localhost HTTP OAuth callbacks are rejected (`allowedOAuthCallback` enforces `https:` only).
    - OpenAPI `/docs` and `/docs/json` are disabled (`404`).
- **Compose production hardening (`compose.identity.production.yaml`)**:
  - Attaches `production-db` strictly as an `external: true` volume named `${IDENTITY_DB_VOLUME:?...}` so Compose never silently creates a blank database volume.
  - Binds `auth` (`127.0.0.1:${IDENTITY_AUTH_PORT:-3000}:3000`) and `web` (`127.0.0.1:${IDENTITY_PORT:-3001}:3001`) strictly to loopback for `sso-edge` upstream routing; never exposes Mailpit or SMTP.
  - `Dockerfile` `auth` target runs `bun run db:migrate && bun run start`.
- **Secret-management guardrails (`scripts/pre-commit-env.sh`, `tests/pre-commit.test.ts`)**:
  - Pre-commit hook refuses `.env.keys*`, `.env.test-production.keys*`, partially staged `.env.*`, unsupported `.env.*` files, and plaintext values in staged `.env.development`/`.env.production`/`.env.test-production`.
  - `.env.identity.production` and `.env.keys` must be git-ignored (`git check-ignore`).
- **Database volume and rollback safety (`docs/deployment.md`)**:
  - Never run two PostgreSQL containers against the same database volume concurrently.
  - Never run `docker compose down -v` against a production or persistent volume.
  - Preserve `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET`, `DATABASE_URL`, `POSTGRES_PASSWORD`, and `IDENTITY_DB_VOLUME` unchanged across cutover; retain the previous SMTP release and legacy `.env.production` untouched for rollback.
- **Controlled email cutover gate (`README.md`, `docs/deployment.md`)**:
  - Production cutover is **blocked** until an operator sends both a verification email and a password-reset email from the verified Resend domain to an approved internal test mailbox, follows both links, and confirms both account journeys succeed. Never send test messages to arbitrary recipients or production users.

## 6. Verification procedures

### Tier 1 — Local unit & guardrail checks

1. Run `bun run test` (verifies `email.test.ts` Mailpit/Resend provider matrix and error sanitization, `provision-oauth-client.test.ts` HTTPS-only production callback rules, and `provider-proof.test.ts`).
2. Run `bun run test:env` (verifies `tests/pre-commit.test.ts` dotenvx encryption/key refusal guardrails and `tests/dev.test.ts` host mapping).
3. Run `bun test apps/server/src/enrollment-invitation.test.ts` directly (verifies production invitation policy unit logic).
4. On the disposable local Compose stack (Doctor passed), verify `GET http://localhost:8080/health/live` returns `200 { "status": "live" }` and `GET http://localhost:8080/health/ready` returns `200 { "status": "ready" }`.

### Tier 2 — Synthetic production-like verification

1. **Standalone production-shaped HTTPS smoke (`PRODREADY-03`)**: The script's `EXIT` trap invokes `docker volume rm` and `docker rm` directly, outside this skill's scrubbed local-Docker wrapper. Do not run it under the standard verification procedure until that cleanup path is reviewed against the local-daemon/resource-ownership rules; leave `PRODREADY-03` `NOT_RUN` until then. After review, the script can validate `/health/ready`, exact `.issuer` match in `/.well-known/openid-configuration`, and `/sign-in`; any result is **synthetic**, sends no email, and proves no production DNS/TLS/Resend/backup readiness.
2. **OpenAPI disabled check (`PRODREADY-04`)**: Against an isolated `test-production` or synthetic production-shaped stack, set `TEST_PROVIDER_URL` to the integration-suite origin and `TEST_PRODUCTION_PROVIDER_URL` to the production-shaped origin, then run `bun run --filter @central-identity/server test:integration` (the suite requires the first variable; this specific test also requires the second). Alternatively, `curl` `/docs` and `/docs/json` directly against the production-shaped origin and verify both return HTTP `404`.
3. **Synthetic cutover & rollback rehearsal (`PRODREADY-07`)**: Only when all required sibling checkouts, synthetic source DB containers, synthetic edge (`127.0.0.1:15443`), and synthetic CA prerequisites are prepared by an operator, run `./scripts/cutover-rehearsal.sh`. Otherwise mark `PRODREADY-07` **BLOCKED**.

### Tier 3 — Actual production verification (Operator-controlled ONLY)

- **Do NOT execute autonomously.** When an operator explicitly approves and conducts a production check per [`docs/deployment.md`](../../../../docs/deployment.md), verify:
  1. `git check-ignore .env.identity.production .env.keys` lists both files; `docker compose ... config --quiet` and `build` succeed without printing secrets.
  2. Production PostgreSQL backup taken and restore verified; rollback release and legacy SMTP settings retained.
  3. Resend sending domain verified with SPF, DKIM, and DMARC propagated.
  4. Public HTTPS checks through `sso-edge`: `GET https://${AUTH_DOMAIN}/health/ready`, `GET https://${AUTH_DOMAIN}/sign-in`, `GET https://${AUTH_DOMAIN}/api/auth/.well-known/openid-configuration` (exact `issuer`), and `404` on `/docs` and `/docs/json`.
  5. Controlled live email gate: one verification message and one password-reset message to an approved internal test account/mailbox from the verified sender, with both links completing end-to-end.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `PRODREADY-01` | Local repository checkout. | Run `bun run test`, `bun run test:env`, and `bun test apps/server/src/enrollment-invitation.test.ts`. | Email provider matrix rejects Mailpit/SMTP/missing key in production and sanitizes Resend errors; HTTPS-only production OAuth callbacks enforced; dotenvx pre-commit hook blocks plaintext secrets and private keys. | Automated unit tests (Tier 1) | Sanitized test runner summary in `proof.txt`. | Unit tests use in-memory fakes; do not prove live Resend delivery or runtime containers. |
| `PRODREADY-02` | Disposable stack with Doctor passed (and DB stopped/unavailable for `503` check). | Call `GET /health/live` and `GET /health/ready` while DB is healthy; optionally verify `503 not_ready` when DB is unreachable. | `/health/live` returns `200 { "status": "live" }`; `/health/ready` returns `200 { "status": "ready" }` when DB is up and `503 { "status": "not_ready" }` when DB is down. | HTTP check (Tier 1/2) | Sanitized method, path, status, and JSON status field in `proof.txt`. | Stopping `db` during a browser run invalidates Doctor; run `503` check only in an isolated test or clean up afterward. |
| `PRODREADY-03` | Local Unix Docker context, Node, and `curl`; first review the script's cleanup against the verification wrapper rules. | Run `./scripts/identity-compose-smoke.sh` only after that cleanup review and local resource ownership are confirmed; otherwise leave `NOT_RUN`. | Builds `compose.identity.production.yaml`, migrates a disposable external DB volume, verifies `/health/ready`, exact HTTPS `issuer`, and `/sign-in`, then cleans up its resources. | Synthetic smoke script (Tier 2, conditional on cleanup review) | Sanitized summary in `proof.txt`, explicitly labeled **synthetic**. | The EXIT trap uses raw `docker volume rm` and `docker rm` rather than the scrubbed wrapper; do not run until reviewed. The script sends **no email** and does **not** prove production DNS, public TLS, Resend delivery, or backups. |
| `PRODREADY-04` | Isolated `test-production` or synthetic production-shaped stack running. | Request `GET /docs`, `GET /docs/json`, `GET /api/auth/config`, and test uninvited signup / HTTP callback rejection. | `/docs` and `/docs/json` return `404`; real production shape returns `{ oauthEnabled: false }`, rejects uninvited signup (`INVITE-02`), and rejects HTTP OAuth callbacks (`OIDCCLIENT-02`). | HTTP check / Automated integration test (Tier 2) | Sanitized status codes (`404`, `200`, `4xx`) in `proof.txt`. | `test-production` (`TEST_PRODUCTION=true`) keeps `oauthEnabled: true`, Mailpit `:8026`, and open signup; only `productionRuntime === true` enforces Resend, `oauthEnabled: false`, and invitations. |
| `PRODREADY-05` | Operator checkout with protected `.env.identity.production` + `.env.keys` and explicit operator approval. | Run `git check-ignore .env.identity.production .env.keys`, `docker compose -f compose.identity.production.yaml config --quiet`, and `build`. | Both secret files are git-ignored; Compose config validates all required variables and external `IDENTITY_DB_VOLUME` without exposing secrets. | Operator CLI check (Tier 3 — **BLOCKED** without operator approval and protected prod files) | `proof.txt` marking `BLOCKED` in autonomous runs; operator-approved runs record exit codes only (never decrypt/print values). | Requires operator-held production `.env.identity.production` and `.env.keys`. |
| `PRODREADY-06` | Operator-approved production cutover window, verified Resend domain (SPF/DKIM/DMARC), and approved internal test mailbox. | Send one verification email and one password-reset email through the normal account flow to the approved internal test mailbox and complete both links. | Both messages arrive from the verified `EMAIL_FROM` sender domain and both links complete account verification and password reset end-to-end. | Operator-controlled live check (Tier 3 — **BLOCKED** in autonomous verification) | `proof.txt` marking `BLOCKED` (autonomous); operator records sanitized confirmation without recipient/tokens/links. | Never run autonomously; never send to arbitrary recipients or production users. |
| `PRODREADY-07` | All 4 sibling checkouts, synthetic PG 17.5 source containers, synthetic edge on `127.0.0.1:15443`, mode-`0600` test-user JSON, and `CUTOVER_ACK_STOP_EDGE`. | Execute `./scripts/cutover-rehearsal.sh`. | Verifies `pg_dump`/`pg_restore`, external volume enforcement (refuses missing volume and dual ownership), data/session digest preservation across old -> independent -> rollback, and `test-oidc-browser.ts`. | Synthetic cutover rehearsal script (Tier 2 — **BLOCKED** without full synthetic multi-repo prerequisites) | Script exit `0` or `BLOCKED` with exact missing prerequisite in `proof.txt`. | Synthetic rehearsal only; does not prove production backup schedules or real production DNS/TLS. |
| `PRODREADY-08` | Operator-approved production deployment (`sso-edge` live) with verified backup/restore and rollback plan. | Confirm backup/restore verified, check public `https://${AUTH_DOMAIN}/health/ready`, `/sign-in`, discovery `.issuer`, `/docs` (`404`), and confirm rollback release + legacy SMTP preserved. | Public health/issuer/portal pass over trusted HTTPS; `/docs` returns `404`; loopback ports not exposed directly to Internet; rollback path verified. | Operator-controlled production check (Tier 3 — **BLOCKED** in autonomous verification) | `proof.txt` marking `BLOCKED` (autonomous); operator records sanitized check results only. | Outside autonomous verification scope; requires explicit operator approval and `sso-edge` coordination. |

## 8. Required evidence

- Clearly label every result with its tier: **Tier 1 (Local)**, **Tier 2 (Synthetic production-like)**, or **Tier 3 (Actual production — operator-controlled)**.
- Separate unit test results from runtime smoke/production results in `proof.txt`.
- Mark Tier 3 scenarios `BLOCKED` (or `NOT_RUN` with reason: requires explicit operator approval) during autonomous verification.
- **Strictly excluded from all evidence**: decrypted `.env*` contents, `.env.keys`, `BETTER_AUTH_SECRET`, `DATABASE_URL` passwords, `POSTGRES_PASSWORD`, `RESEND_API_KEY`, OAuth client secrets, email verification/reset tokens, real production user addresses, and raw container logs.

## 9. Related implementation files

- [docs/deployment.md](../../../../docs/deployment.md) (step-by-step production deployment, Resend cutover, and rollback runbook)
- [compose.identity.production.yaml](../../../../compose.identity.production.yaml) (standalone production Compose with external `IDENTITY_DB_VOLUME`, loopback port bindings, `EMAIL_PROVIDER=resend`)
- [compose.test-production.yaml](../../../../compose.test-production.yaml) (isolated `test-production` HTTPS + Mailpit `:8026` override)
- [Dockerfile](../../../../Dockerfile) (`build`, `auth` with `db:migrate && start`, `web` production stages)
- [scripts/identity-compose-smoke.sh](../../../../scripts/identity-compose-smoke.sh) (synthetic standalone HTTPS smoke)
- [scripts/cutover-rehearsal.sh](../../../../scripts/cutover-rehearsal.sh) (synthetic multi-repo cutover, backup/restore, and rollback rehearsal)
- [scripts/pre-commit-env.sh](../../../../scripts/pre-commit-env.sh) and [scripts/env-all.sh](../../../../scripts/env-all.sh)
- [.env.identity.production.example](../../../../.env.identity.production.example) and [.env.test-production.example](../../../../.env.test-production.example)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (production startup env validation)
- [apps/server/src/email.ts](../../../../apps/server/src/email.ts) (Mailpit vs. Resend provider enforcement and error sanitization)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`/health/live`, `/health/ready`, `openApiEnabled` gate)
- [packages/db/src/db.ts](../../../../packages/db/src/db.ts) (`databaseReady`)

## 10. Related automated tests

- [apps/server/src/email.test.ts](../../../../apps/server/src/email.test.ts) (provider profile validation and Resend error sanitization; in `bun run test`).
- [apps/server/src/provision-oauth-client.test.ts](../../../../apps/server/src/provision-oauth-client.test.ts) (HTTPS-only production callback enforcement; in `bun run test`).
- [apps/server/src/enrollment-invitation.test.ts](../../../../apps/server/src/enrollment-invitation.test.ts) (production invitation policy; run directly via `bun test apps/server/src/enrollment-invitation.test.ts`).
- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`does not expose OpenAPI in production-like mode` requires `TEST_PRODUCTION_PROVIDER_URL`; the test runner also requires `TEST_PROVIDER_URL` to run the suite; `keeps public OIDC discovery and readiness available`).
- [tests/pre-commit.test.ts](../../../../tests/pre-commit.test.ts) and [tests/dev.test.ts](../../../../tests/dev.test.ts) (`bun run test:env`).

## 11. Gotchas and security boundaries

- **Synthetic != Production**: A passing `./scripts/identity-compose-smoke.sh` or `./scripts/cutover-rehearsal.sh` never proves production DNS, public TLS, Resend domain verification, real email delivery, or production backup schedules.
- **No autonomous production actions**: Never decrypt `.env.production` or `.env.identity.production`, never run production Compose commands, never send live Resend emails, and never run destructive Docker/volume commands (`down -v`) without explicit operator approval.
- **OpenAPI exposure rule**: `openApiEnabled` in `apps/server/src/index.ts` requires `NODE_ENV === "development" && LOCAL_DEVELOPMENT === "true" && TEST_PRODUCTION !== "true"`. Notice that default `compose.yaml` (full Docker dev stack) does not set `LOCAL_DEVELOPMENT=true`, whereas Bun-hosted `scripts/dev.ts` (`bun run dev`) does. Both production and `test-production` always return `404` on `/docs` and `/docs/json`.
- **External DB volume single-owner rule**: Never run two PostgreSQL containers against `IDENTITY_DB_VOLUME` simultaneously, and never delete or recreate the external production volume.
- **Legacy `.env.production` retention**: Do not overwrite or decrypt legacy `.env.production` during Resend cutover; keep the previous SMTP release intact until the rollback window closes.

## 12. Out-of-scope behavior

- Autonomous execution of production deployment, rollback, or live Resend email sends.
- `sso-edge` repository ingress configuration and TLS certificate provisioning (owned by the sibling `sso-edge` repository).
- Local browser portal journeys (Level 1) and local OIDC/RP functional flows (Levels 2–3).
