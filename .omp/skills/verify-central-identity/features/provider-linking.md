# External Provider Linking (`PROVLINK`)

## 1. Purpose

Verify Central Identity's External Provider (Google and GitHub) authentication configuration, explicit Provider Link rules, prevention of unsafe automatic email-based account linking, provider-link confirmation checks in the Authentication Portal, and operator **Reviewed Recovery** provider-proof validation.

## 2. Sub-features

- `PROVLINK.config`: Enable/disable Google and GitHub External Providers by runtime profile (`development`, `test-production`, `production`) and report `oauthEnabled` via `GET /api/auth/config`.
- `PROVLINK.implicit-linking-prevention`: Enforce `disableImplicitLinking: true` and require verified provider email so matching email addresses alone never link or claim a Central Identity.
- `PROVLINK.explicit-link`: Allow an already-authenticated Central Identity to explicitly initiate `Link Google` or `Link GitHub` in the Authentication Portal (`authClient.linkSocial`) and confirm the link via `authClient.listAccounts()` rather than trusting URL query hints.
- `PROVLINK.linked-signin`: Authenticate an existing Central Identity via an already-linked Google or GitHub External Provider (`authClient.signIn.social`).
- `PROVLINK.reviewed-recovery`: Validate Google/GitHub access token proofs (`verifyProviderAccount`) and link a provider to an existing credentialed Central Identity via operator CLI (`bun run recover:identity`) after verifying the old Central password and explicit human confirmation.

## 3. User-facing and operator-facing entry points

- Browser portal (unauthenticated): `/sign-in` (`Continue with Google`, `Continue with GitHub` buttons when `oauthEnabled === true`; displays refusal banner on `?error=...`).
- Browser portal (authenticated): `/` (`Link Google`, `Link GitHub` buttons when `oauthEnabled === true`; handles `/?providerLinked=<provider>` by checking `authClient.listAccounts()`).
- HTTP API: `GET /api/auth/config`, Better Auth social/linking endpoints (`/api/auth/sign-in/social`, `/api/auth/link-social`, `/api/auth/list-accounts` — excluded from local OpenAPI docs).
- Operator CLI (interactive TTY only):
  - Root script: `bun run recover:identity <email> <google|github>`
  - Server script: `bun run --filter @central-identity/server recover-identity <email> <google|github>`

## 4. Preconditions

- **Automated unit tests (always runnable locally without network/credentials)**:
  - `bun test apps/server/src/provider-proof.test.ts`
  - `bun test apps/web/src/provider-link.test.ts` (must be run directly; not in `apps/web/package.json`)
- **Configuration & UI checks**: Baseline disposable Compose stack with Doctor passed (`GET /api/auth/config`, `/sign-in`, `/`).
- **Live external-provider sign-in, explicit browser linking, or live Reviewed Recovery**: Requires registered Google/GitHub OAuth apps, non-personal test provider accounts, configured callback URLs, and (for local HTTPS test-production) trusted Caddy CA. **Unavailable in local default Compose and prohibited with real personal credentials -> mark runtime execution `BLOCKED`.**

## 5. Business rules

- **Runtime profile gating (`auth.ts` and `index.ts`)**:
  - `oauthEnabled = NODE_ENV !== "production" || TEST_PRODUCTION === "true"`.
  - Real production (`NODE_ENV === "production"` and `TEST_PRODUCTION !== "true"`): External Providers and account linking are **disabled** (`socialProviders` empty, `account.accountLinking` omitted, `GET /api/auth/config` returns `{ oauthEnabled: false }`, and `recover-identity.ts` refuses to run).
  - Isolated `test-production` (`NODE_ENV === "production"` and `TEST_PRODUCTION === "true"`): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, and `GITHUB_CLIENT_SECRET` are all required at startup.
  - Local development (`NODE_ENV !== "production"`): `GOOGLE_*` and `GITHUB_*` are optional env vars; each provider is registered in `socialProviders` **only** when both its client ID and client secret are non-empty. However, `GET /api/auth/config` still returns `{ oauthEnabled: true }` even when those env vars are empty!
- **Explicit linking only (no email-based auto-linking)**:
  - `account.accountLinking` is configured with `{ enabled: true, disableImplicitLinking: true, allowDifferentEmails: true }` when `oauthEnabled` is true.
  - A matching email address alone **never** authorizes linking an External Provider to an existing Central Identity.
  - Non-signup user creation (`databaseHooks.user.create.before`) requires `newUser.email && newUser.emailVerified`; unverified external provider emails are rejected (`return false`).
- **GitHub scope**: Configured with `scope: ["read:user", "user:email"]` so users with private emails can grant access to a verified email.
- **Link confirmation in the portal (`confirmedLinkedProvider`)**:
  - After `authClient.linkSocial` returns to `/?providerLinked=<provider>`, `Portal` calls `authClient.listAccounts()` and displays `<Provider> account linked successfully.` **only** when the returned account list contains an entry with `providerId === providerHint`. A `?providerLinked=google` or `?providerLinked=github` query parameter alone never confirms a Provider Link.
- **Provider proof verification (`verifyProviderAccount`)**:
  - Google: fetches `https://openidconnect.googleapis.com/v1/userinfo` with Bearer token; requires valid `sub` (`/^[A-Za-z0-9_-]{1,255}$/`), non-empty `email`, and `email_verified === true`.
  - GitHub: fetches `https://api.github.com/user` and `https://api.github.com/user/emails`; requires positive safe-integer `id` and a `primary === true && verified === true` email entry.
- **Operator Reviewed Recovery (`recover-identity.ts`)**:
  - Allowed only in development and `test-production`, and only in an interactive TTY (`process.stdin.isTTY`).
  - Requires: (1) existing non-disabled Central Identity with retained `credential` password, (2) verified old Central password, (3) valid live Google/GitHub access token passing `verifyProviderAccount()`, and (4) explicit operator confirmation typing `LINK <providerAccountId>` after verifying ownership beyond matching email.
  - Inserts into `account` inside a DB transaction with row lock (`FOR UPDATE`) and `pg_advisory_xact_lock`, rejecting already-linked provider on the same Central Identity or provider account already linked to another Central Identity. Retains existing Central sessions and credentials.
- **Unlinking is NOT supported**: The repository contains no provider unlinking UI button, server route, or CLI command.

## 6. Verification procedures

### Automated unit test procedure (runnable without external providers)

1. Run `bun test apps/server/src/provider-proof.test.ts` to verify Google and GitHub proof validation rejects unverified emails and binds provider `sub` / numeric `id`.
2. Run `bun test apps/web/src/provider-link.test.ts` to verify that `?providerLinked=<provider>` alone never confirms a linked account when `listAccounts()` omits that provider.

### Local runtime boundary checks (Level 1 — no external credentials)

1. **Configuration check (`PROVLINK-01`)**: Call `GET http://localhost:8080/api/auth/config` on the disposable local stack and verify `{ "oauthEnabled": true }`. Note that `compose.yaml` leaves `GOOGLE_*`/`GITHUB_*` empty, so visible portal buttons do not indicate configured provider credentials.
2. **Spoofed link-hint check (`PROVLINK-04`)**: While signed into a disposable credential account (`SIGNIN-01`), open `http://localhost:8080/?providerLinked=google` and confirm the portal does **not** display `Google account linked successfully.` (because `listAccounts()` only has `credential`).
3. **Refusal error banner check (`PROVLINK-03`)**: While signed out, open `http://localhost:8080/sign-in?error=account_not_linked` and confirm the portal renders `Sign-in was refused. Use the provider already linked to your identity; matching email never links accounts.`.
4. **Live Google/GitHub login, live explicit linking, and live Reviewed Recovery (`PROVLINK-02`, `PROVLINK-04`, `PROVLINK-05`)**: Do **not** automate with real personal Google/GitHub credentials. Report live external-provider runtime scenarios as **BLOCKED** and cite the unit tests above.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `PROVLINK-01` | Doctor passed on local dev stack (or production-shaped stack for `oauthEnabled: false`). | Call `GET /api/auth/config` and inspect `/sign-in` and `/` UI. | Local dev returns `{ oauthEnabled: true }` and displays Google/GitHub buttons (even if env creds are empty); real production returns `{ oauthEnabled: false }` and hides all External Provider sign-in and linking controls. | HTTP check + Browser (WebKit) | Sanitized config response summary; clean empty-form/redacted snapshot; `proof.txt` entry. | In local dev, `oauthEnabled: true` does not prove provider client IDs/secrets are configured. |
| `PROVLINK-02` | Configured non-personal test Google/GitHub OAuth app + already-linked disposable identity. | Click `Continue with Google` or `Continue with GitHub` on `/sign-in` with a linked provider account. | Central Identity authenticates the linked Central Identity and establishes a Central SSO Session. | **BLOCKED** in local-only verification (no local mock External Provider; real personal credentials prohibited) | `proof.txt` marking `BLOCKED` with missing external test provider boundary. | `docs/improvement.md` records Google/GitHub callbacks as deferred and unverified for local HTTP. |
| `PROVLINK-03` | Unit test (`provider-proof.test.ts`) + browser refusal banner check; full runtime requires test External Provider matching an existing email. | Attempt social sign-in with an unlinked External Provider whose email matches an existing Central Identity, or test unverified provider email proof. | `disableImplicitLinking: true` refuses automatic email-based linking; `/sign-in?error=...` displays `Sign-in was refused. Use the provider already linked to your identity; matching email never links accounts.`; `verifyProviderAccount` rejects unverified emails. | Unit test + Browser banner check (live IdP-to-provider roundtrip: **BLOCKED**) | Unit test pass output; clean error-banner snapshot; `proof.txt` marking live external roundtrip `BLOCKED`. | Live implicit-linking rejection against Google/GitHub requires external OAuth apps. |
| `PROVLINK-04` | Signed-in disposable identity (`SESS-01`) + unit test (`provider-link.test.ts`). | (a) Navigate to `/?providerLinked=google` without a Google account linked; (b) click `Link Google`/`Link GitHub` with live provider credentials. | (a) Portal calls `listAccounts()` and does **not** display link-success toast; (b) live linking requires real/sandbox External Provider OAuth flow (**BLOCKED**). | Browser (WebKit) for spoofed hint + Unit test (`provider-link.test.ts`); live link: **BLOCKED** | Redacted snapshot showing no false success toast; unit test output; `proof.txt` marking live link `BLOCKED`. | Live explicit linking cannot be completed locally without external OAuth credentials. |
| `PROVLINK-05` | Unit test (`provider-proof.test.ts`); live CLI requires interactive TTY, dev/test-prod DB, disposable credentialed user, and real Google/GitHub access token. | Verify `verifyProviderAccount("google"|"github", token)` via unit test; note `recover:identity` CLI rejects real production (`NODE_ENV=production` without `TEST_PRODUCTION=true`). | Unit tests prove unverified emails are rejected and verified accounts bind `sub` (Google) or numeric `id` (GitHub); CLI enforces old password + live proof + `LINK <accountId>` confirmation + uniqueness locks. | Unit test (`provider-proof.test.ts`); live CLI runtime: **BLOCKED** | Unit test result in `proof.txt` (separate from runtime `BLOCKED` status for live CLI). | Live `recover-identity` calls live Google/GitHub APIs and requires an interactive TTY. |
| `PROVLINK-06` | Source inspection of `apps/web/src/portal.tsx` and `apps/server/src/`. | Check for External Provider unlinking capability. | **Unsupported**: no provider unlink UI, server route, or CLI exists in the current implementation. | Source inspection (Runtime: `NOT_RUN` / unsupported) | Documented as unsupported in `proof.txt` if requested. | Do not claim unlinking is supported. |

## 8. Required evidence

- Separate **automated unit test results** (`provider-proof.test.ts`, `provider-link.test.ts`) from **runtime verification results** (`PASS` for `/api/auth/config` and spoofed-hint check; `BLOCKED` for live external-provider flows).
- `proof.txt` entry per scenario with Scenario ID, Feature ID (`PROVLINK`), method, environment, preconditions, expected vs. actual behavior, result state, sanitized paths, and limitations.
- **Strictly excluded from all evidence**: OAuth provider client secrets, Google/GitHub access tokens, OAuth state/codes, personal email addresses, passwords, and session cookies.

## 9. Related implementation files

- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`oauthEnabled`, `socialProviders`, `account.accountLinking`, `databaseHooks.user.create.before`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`GET /api/auth/config`)
- [apps/server/src/provider-proof.ts](../../../../apps/server/src/provider-proof.ts) (`verifyProviderAccount`)
- [apps/server/src/recover-identity.ts](../../../../apps/server/src/recover-identity.ts) (`bun run recover:identity` CLI)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`SignOut` linking UI, `Portal` social sign-in, `listAccounts` confirmation, error banner)
- [apps/web/src/provider-link.ts](../../../../apps/web/src/provider-link.ts) (`confirmedLinkedProvider`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`account` table)

## 10. Related automated tests

- [apps/server/src/provider-proof.test.ts](../../../../apps/server/src/provider-proof.test.ts) (included in `bun run test`; mocks `fetch` for Google and GitHub verified-email and subject/ID binding).
- [apps/web/src/provider-link.test.ts](../../../../apps/web/src/provider-link.test.ts) (verifies query hint alone never confirms linking; **not** wired into `apps/web/package.json` — run via `bun test apps/web/src/provider-link.test.ts`).

## 11. Gotchas and security boundaries

- **Never use real personal provider accounts**: Never automate Google or GitHub login or paste personal access tokens into verification runs.
- **Config vs. credential mismatch in local dev**: `GET /api/auth/config` returns `{ oauthEnabled: true }` whenever `NODE_ENV !== "production" || TEST_PRODUCTION === "true"`, even though `compose.yaml` leaves `GOOGLE_*` and `GITHUB_*` empty. Clicking provider buttons in default local Compose fails because `socialProviders` has no registered providers.
- **No implicit email linking**: Matching email addresses never authorize a Provider Link (Central Identity) or an Identity Link (Relying Party).
- **Script name discrepancy**: Root `package.json` exposes `bun run recover:identity`, whereas `apps/server/package.json` names the script `recover-identity`.
- **No local mock provider boundary**: Until a local mock OAuth/OIDC external provider test fixture is added as a separate follow-up task, live external-provider sign-in and linking remain `BLOCKED`.

## 12. Out-of-scope behavior

- Self-service email/password reset (covered in [`RECOV`](./recovery.md)).
- Relying Party account-linking (`Identity Link`) inside Book Bidding and Read in Peace (covered in [`CROSSAPP`](./cross-app-sso.md)).
- External Provider unlinking (not supported in the current implementation).
