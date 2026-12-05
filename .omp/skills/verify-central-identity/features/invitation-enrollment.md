# Invitation-based Enrollment (`INVITE`)

## 1. Purpose

Verify Central Identity's production invitation-gated enrollment policy: enforcing single-use, email-bound, expiring enrollment invitations during real production credential signup (`productionRuntime === true`), rejecting uninvited/invalid/expired/consumed/email-mismatched signups, and distinguishing open development/test-production signup from production enforcement.

This feature map explicitly distinguishes **implemented enforcement** from **unsupported/missing capabilities** (there is currently no invitation-issuance CLI/API/UI in the repository, and `productionRuntime === true` is coupled to `EMAIL_PROVIDER=resend`).

## 2. Sub-features

- `INVITE.policy`: Distinguish `productionRuntime === true` (invitation required) from development and `TEST_PRODUCTION=true` (open credential signup without an invitation).
- `INVITE.acceptance`: Accept and atomically consume a valid, unexpired, unconsumed invitation matching the registrant's normalized email when sent via `/sign-up?invitation=<token>` (`x-enrollment-invitation` header).
- `INVITE.rejection`: Reject registration in production when the invitation header is missing, unknown, expired, already consumed, or bound to a different email address.
- `INVITE.issuance`: Operator invitation issuance and delivery workflow (**not implemented** in the current repository).

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /sign-up?invitation=<token>` (reads `invitation` query parameter and forwards it as the `x-enrollment-invitation` HTTP request header on `POST /api/auth/sign-up/email`).
- HTTP API: `POST /api/auth/sign-up/email` with request header `x-enrollment-invitation: <raw-token>`.
- Database table: `enrollment_invitation` (`id`, `email`, `token_hash`, `expires_at`, `consumed_at`, `created_at` — migration `packages/db/src/migrations/0003_enrollment_invitation.sql`).
- Operator invitation issuance CLI/API: **None implemented** (do not invent a command).

## 4. Preconditions

- **Automated unit tests (always runnable locally)**:
  - `bun test apps/server/src/enrollment-invitation.test.ts` (must be invoked directly; currently omitted from `apps/server/package.json`'s `"test"` script).
- **Uninvited rejection check against synthetic production-shaped runtime (`INVITE-02`)**:
  - Disposable production-shaped stack (`NODE_ENV=production`, `TEST_PRODUCTION` unset/false, `EMAIL_PROVIDER=resend` with synthetic `RESEND_API_KEY`, disposable external PostgreSQL volume — e.g., same shape as `scripts/identity-compose-smoke.sh`). Because uninvited signup is rejected in `databaseHooks.user.create.before` before user creation or email delivery, no outbound Resend request occurs.
- **Live end-to-end invitation acceptance with safe local email delivery (`INVITE-03`, `INVITE-04`, `INVITE-05`)**:
  - **BLOCKED** in the current codebase:
    1. No invitation issuance CLI/endpoint exists to create an `enrollment_invitation` row and token.
    2. `apps/server/src/auth.ts` uses the same `productionRuntime = NODE_ENV === "production" && TEST_PRODUCTION !== "true"` flag for both invitation enforcement (`enrollment-invitation.ts`) and mandatory `EMAIL_PROVIDER=resend` (`email.ts`). Accepting a valid invitation in `productionRuntime === true` would trigger Better Auth's `sendVerificationEmail` through Resend rather than Mailpit, whereas `TEST_PRODUCTION=true` enables Mailpit by setting `productionRuntime === false`, which disables invitation enforcement.
  - **Never** use real production invitations, real production databases, or real email recipients for verification.

## 5. Business rules

- **Runtime policy matrix**:
  - `NODE_ENV=development` (`productionRuntime === false`): credential signup is open without an invitation (`username` is still required).
  - `NODE_ENV=production`, `TEST_PRODUCTION=true` (`productionRuntime === false`): credential signup is open without an invitation (`username` is still required); uses isolated Mailpit on `:8026`.
  - `NODE_ENV=production`, `TEST_PRODUCTION` unset or `false` (`productionRuntime === true`): `databaseHooks.user.create.before` on `/api/auth/sign-up/email` invokes `allowCredentialSignup()` and requires a valid `x-enrollment-invitation` header.
- **Invitation validation and consumption (`auth.ts:135-165`)**:
  - Incoming `x-enrollment-invitation` token is hashed with SHA-256 (`createHash("sha256").update(token).digest("hex")`) and matched against `enrollment_invitation.token_hash`.
  - Query requires ALL of: matching `tokenHash`, `email` equal to `newUser.email.trim().toLowerCase()`, `expiresAt > now`, and `consumedAt IS NULL`.
  - On match, atomically sets `consumedAt = now` and returns `true`; otherwise returns `false` and Better Auth aborts user creation.
- **Malformed credential signup**: Missing or empty `username` is rejected (`return false`) in both development and production runtimes.
- **Portal behavior (`apps/web/src/portal.tsx`)**:
  - Reads `?invitation=` from `window.location.search` and attaches `x-enrollment-invitation` header only when non-empty.
  - When the server rejects signup (missing/invalid/expired/consumed invitation), the portal displays the generic alert `Registration failed. Check your details or try a different username or email.`.

## 6. Verification procedures

### Automated unit test procedure

1. Run `bun test apps/server/src/enrollment-invitation.test.ts` directly (note: `bun run test` does **not** run this file because it is absent from `apps/server/package.json`).
2. Confirm all three unit tests pass:
   - Development (`productionRuntime: false`) allows credential signup without an invitation.
   - Production (`productionRuntime: true`) rejects missing and invalid tokens and allows the policy helper to accept a valid token when its supplied callback returns true.
   - Missing `username` is rejected in the policy helper.
   - These tests stub `consumeInvitation`; they do not exercise the Drizzle update query, database atomicity, email normalization, expiry, or replay behavior.

### Synthetic production-shaped uninvited rejection procedure (optional, Level 1/4)

1. Against an isolated disposable production-shaped stack (`NODE_ENV=production`, `TEST_PRODUCTION` unset, synthetic `RESEND_API_KEY`, disposable PostgreSQL volume — never real production), submit `POST /api/auth/sign-up/email` with a synthetic `@example.invalid` email and valid username **without** `x-enrollment-invitation` (and once with a random `x-enrollment-invitation` header).
2. Confirm both requests are rejected (`>= 400`) before user creation and without making any outbound email call.
3. Do **not** insert ad-hoc production rows or trigger real Resend sends to test invitation acceptance.

### End-to-end acceptance / expiry / replay runtime procedure

- **BLOCKED** until follow-up tasks add (a) an operator invitation-issuance workflow and (b) an isolated verification capability (or integration test harness with an in-memory/mock email sender) that tests `productionRuntime === true` invitation acceptance without calling Resend.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `INVITE-01` | Local repo checkout (`enrollment-invitation.test.ts`) + development stack (`ENROLL-01`). | Verify development (`NODE_ENV=development`) and `test-production` (`TEST_PRODUCTION=true`) allow signup without `x-enrollment-invitation`, while `productionRuntime: true` enforces it. | Unit test passes; development browser signup succeeds without an invitation header. | Unit test + Browser (dev) | Unit test result (`bun test apps/server/src/enrollment-invitation.test.ts`); cross-ref `ENROLL-01` in `proof.txt`. | `enrollment-invitation.test.ts` is omitted from `apps/server/package.json` `test` script. |
| `INVITE-02` | Disposable synthetic production-shaped stack (`productionRuntime === true`, synthetic Resend key) or unit test. | Submit `POST /api/auth/sign-up/email` without `x-enrollment-invitation` (or open `/sign-up` without `?invitation=`). | Signup is rejected (`4xx`) before user creation or email delivery; portal shows generic `Registration failed...` alert. | Unit test / HTTP check on disposable production-shaped stack | Sanitized HTTP status (`>= 400`) and unit test result in `proof.txt`. | Standard local Compose (`compose.yaml`) runs `NODE_ENV=development`, not `productionRuntime === true`; requires disposable production-shaped stack for live HTTP check. |
| `INVITE-03` | Unit test (`enrollment-invitation.test.ts`); live runtime requires issuance tooling plus a safe non-Resend verification boundary. | Register via `/sign-up?invitation=<valid-token>` in `productionRuntime === true`. | Source hook hashes the token, matches the normalized email, future expiry, and unconsumed state, then updates `consumedAt` before user creation and sends verification email. | Unit test of policy helper (mocked callback); live runtime: **BLOCKED** | Test result and `proof.txt` marking live runtime `BLOCKED` due to missing issuance CLI and Resend coupling. | Unit tests do not execute the DB adapter query or prove atomic consumption. No invitation issuance CLI exists. |
| `INVITE-04` | Source inspection plus disposable production-shaped stack or future DB-backed test. | Submit `/sign-up?invitation=invalid-synthetic-token` or a mismatched email in `productionRuntime === true`. | Source hook returns false before user creation when token lookup fails. | Source inspection; live check: **BLOCKED** | `proof.txt` marking runtime `BLOCKED` unless a safe disposable production-shaped stack is available. | The DB query at `auth.ts:147-160` is not covered by the current unit tests. |
| `INVITE-05` | DB-backed integration fixture with expired or consumed invitation row. | Attempt signup with expired and already-consumed invitations. | Source query requires `expiresAt > now` and `consumedAt IS NULL`; non-matching rows do not pass the hook. | **BLOCKED** for runtime / automated DB integration | `proof.txt` marking `BLOCKED` and noting the missing DB-backed invitation test and issuance CLI. | The current policy unit test stubs `consumeInvitation`; it does not validate query atomicity, expiry, or replay. |
| `INVITE-06` | Source inspection of `apps/server/src/` and `package.json`. | Check for operator invitation issuance CLI, admin API, or portal workflow. | **Unsupported / not implemented**: no invitation issuance command, endpoint, or email flow exists in this repository. | Source inspection (Runtime: `BLOCKED` / unsupported) | Documented as unsupported gap in `proof.txt` and final report. | Proposed future capability only; do not invent commands. |

## 8. Required evidence

- Report unit test results (`apps/server/src/enrollment-invitation.test.ts`) separately from runtime verification results.
- Record `BLOCKED` explicitly for live end-to-end invitation issuance, acceptance, expiry, and replay scenarios with the exact missing prerequisites.
- **Strictly excluded from all evidence**: raw invitation tokens, `?invitation=` URL query parameters, `x-enrollment-invitation` header values, passwords, and real email addresses.

## 9. Related implementation files

- [apps/server/src/enrollment-invitation.ts](../../../../apps/server/src/enrollment-invitation.ts) (`allowCredentialSignup`)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`productionRuntime`, `databaseHooks.user.create.before` SHA-256 `consumeInvitation` query)
- [apps/server/src/email.ts](../../../../apps/server/src/email.ts) (`createEmailSender` coupling `productionRuntime` to `EMAIL_PROVIDER=resend`)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Enrollment` reading `?invitation=` and sending `x-enrollment-invitation`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`enrollmentInvitation` table)
- [packages/db/src/migrations/0003_enrollment_invitation.sql](../../../../packages/db/src/migrations/0003_enrollment_invitation.sql)

## 10. Related automated tests

- [apps/server/src/enrollment-invitation.test.ts](../../../../apps/server/src/enrollment-invitation.test.ts) (unit tests for `allowCredentialSignup` — **inconsistency**: omitted from `apps/server/package.json`'s `"test"` script; run via `bun test apps/server/src/enrollment-invitation.test.ts`).

## 11. Gotchas and security boundaries

- **No invitation issuance tooling exists yet**: Although the `enrollment_invitation` table, portal `?invitation=` forwarding, and `auth.ts` consumption hook are implemented, no CLI or API exists to issue invitations.
- **`test-production` does NOT enforce invitations**: `TEST_PRODUCTION=true` sets `productionRuntime = false`, so `bun run dev:prod` keeps credential signup open and cannot test invitation enforcement.
- **`productionRuntime` couples invitations to Resend**: When `productionRuntime === true`, `createEmailSender()` rejects Mailpit and requires `EMAIL_PROVIDER=resend`. Do not supply real Resend credentials or real recipients to test invitations.
- **Token secrecy**: `?invitation=<token>` is a sensitive query parameter; never capture URLs, screenshots, or logs containing an invitation token.
- **Test script omission**: Running `bun run test` will silently skip `enrollment-invitation.test.ts`. Invoke it explicitly until `apps/server/package.json` is updated in a follow-up task.

## 12. Out-of-scope behavior

- Open local development registration and Mailpit email verification (covered in [`ENROLL`](./enrollment.md)).
- Production Resend domain verification and operator-approved live email checks (covered in [`PRODREADY`](./production-readiness.md)).
- Building an invitation-issuance CLI or decoupling invitation enforcement from `EMAIL_PROVIDER` (follow-up implementation tasks).
