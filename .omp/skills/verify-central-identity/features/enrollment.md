# Enrollment (`ENROLL`)

## 1. Purpose

Verify self-service Central Identity registration in development, including input validation, duplicate username/email rejection, verification email delivery through local Mailpit, email verification completion, subsequent credential sign-in, and invalid/expired verification link rejection.

Production invitation-gated enrollment policies are documented separately in [Invitation-based Enrollment](./invitation-enrollment.md) (`INVITE`).

## 2. Sub-features

- `ENROLL.register` (`register`): Submit name, username, email address, and password on `/sign-up`.
- `ENROLL.validation` (`validation`): Enforce client-side and server-side username, email, and password constraints (including reserved usernames).
- `ENROLL.duplicate` (`duplicate`): Reject duplicate email or username registrations (including case-insensitive username collisions) without leaking which field exists.
- `ENROLL.verify` (`verify`): Confirm verification email delivery in local Mailpit, follow the verification link, and land on `/sign-in?verified=1`.
- `ENROLL.post-verify-signin` (`post-verify-signin`): Sign in with the newly verified Central Identity and establish a Central SSO Session.
- `ENROLL.invalid-link` (`invalid-link`): Reject invalid or expired email verification tokens at `/api/auth/verify-email`.

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /sign-up` directly (supports optional `?oauth_query=...` and `?invitation=...`).
- Browser portal navigation: `Create a Central Identity` link from `/sign-in` (forwards `oauth_query` when present).
- Local email inbox: Mailpit at `http://localhost:8025` (development) or `http://localhost:8026` (isolated test-production). Use its search API only for a presence boolean; never inspect the Mailpit UI or return message data.
- HTTP API (Better Auth): `POST /api/auth/sign-up/email`, `POST /api/auth/send-verification-email`, `GET /api/auth/verify-email` (token stays in transient request memory; never record the query or URL).

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md) (development mode where `NODE_ENV=development` and `EMAIL_PROVIDER=mailpit`).
- Fresh managed WebKit tab opened via Eval's `browser` tool.
- Unique synthetic identity per run:
  - Email: `verify-$RUN_ID@example.test`.
  - Username: unique `3` to `30` characters using only ASCII letters, numbers, or underscores (`[A-Za-z0-9_]+`, no hyphens, not a reserved word).
  - Password: at least `8` characters.
- Local Mailpit reachable on `127.0.0.1:8025` (owned by this run's Compose project).

## 5. Business rules

- **Development vs. production policy**: In development (`NODE_ENV !== "production"`) and isolated test-production (`TEST_PRODUCTION === "true"`), credential registration is open without an invitation (`productionRuntime === false`). In real production (`NODE_ENV === "production"` and `TEST_PRODUCTION !== "true"`), `user.create.before` requires and consumes a valid `x-enrollment-invitation` token bound to the email address (see [`INVITE`](./invitation-enrollment.md)).
- **Input validation**:
  - `name`: required non-empty string.
  - `username`: required, `3`–`30` characters, normalized to lowercase, matching `/^[a-z0-9_]+$/`, and excluding reserved usernames: `admin`, `api`, `auth`, `root`, `support`, `www`.
  - `email`: valid email address, unique in `user.email`.
  - `password`: minimum `8` characters.
- **Submission response**: On HTTP `2xx`, `/sign-up` displays `If this email can be enrolled, check your inbox for next steps.` (and a matching status toast). On HTTP error (`4xx`/`5xx`, including duplicate username/email, reserved username, or missing/invalid production invitation), `/sign-up` displays the generic alert `Registration failed. Check your details or try a different username or email.` without disclosing which field failed.
- **Verification email**: Better Auth sends a plain-text message on sign-up (`sendOnSignUp: true`). Keep the message content private; use Mailpit's search API for a presence boolean and transient memory only when following its link.
- **Verification destination**: `verificationCallback()` sets `callbackURL` to `<origin>/sign-in?verified=1` (plus `resume_client_id` and `resume_redirect_uri` only when enrolled from an OIDC authorization flow, stripping `oauth_query` and `sig`).
- **Rate limiting**: `/sign-up/email` is rate-limited to `5` requests per `60s`.
- **Expired/invalid tokens**: `GET /api/auth/verify-email?token=...` rejects expired or invalid JWT verification tokens (`>= 400`).

## 6. Verification procedures

### Browser portal procedure (Level 1)

1. Confirm Doctor passed and open `http://localhost:8080/sign-up` in a fresh managed WebKit tab.
2. **Empty form baseline**: Save an empty-form snapshot and screenshot before entering any values.
3. **Input validation (`ENROLL-02`)**: Optionally verify HTML constraint validation (e.g., hyphenated username such as `bad-name` or password shorter than `8` chars) prevents submission, or submit a reserved username such as `admin` (which passes the HTML pattern but fails server validation) and confirm the generic registration error alert appears. Clear fields before capturing an error screenshot.
4. **Valid registration (`ENROLL-01`)**: Fill `Name`, `Username`, `Email address`, and `Password` with disposable values. Activate `Continue`. Verify the safe status `If this email can be enrolled, check your inbox for next steps.` Do not capture or inspect the filled form; capture only an identity-free status region. Do not treat this message alone as proof of account creation.
5. **Mailpit delivery and verification (`ENROLL-04`)**: Check message presence through the local Mailpit search API and reduce the response to a boolean without exposing the query or response. Retrieve the verification link only in transient memory, navigate to it in the same Eval operation and browser context, and discard it after reaching a clean page. Never inspect Mailpit UI, message rows, subjects, recipients, bodies, links, or token-bearing URLs. Confirm the clean `/sign-in?verified=1` result and the safe status text `Email verified. You can now sign in.`.
6. **Sign-in after verification (`ENROLL-05`)**: Complete credential sign-in on `/sign-in` per [`SIGNIN-01`](./sign-in.md), confirm `Central SSO Session active` and non-null `GET /api/auth/get-session`. Capture only a redacted snapshot and an identity-free result region screenshot.
7. **Duplicate rejection (`ENROLL-03`)**: Open `/sign-up` again after the first registration and submit a registration reusing either the same email or the same username (including different letter casing). Confirm the generic error alert (`Registration failed. Check your details or try a different username or email.`) or generic non-enumerating behavior without asserting which field collided. Clear fields before capturing an error screenshot.
8. **Invalid verification link (`ENROLL-06`)**: Send a request using a synthetic invalid token held in local memory and record only the HTTP status and query-free path; alternatively use the expired-token integration test. Verify status `>= 400` and no verification side effect. Never print or save the request URL or token.

### HTTP / automated test procedure

- Run `TEST_PROVIDER_URL=http://localhost:8080 TEST_MAILPIT_URL=http://localhost:8025 DATABASE_URL=... bun run --filter @central-identity/server test:integration` to run automated enrollment, duplicate username rejection, Mailpit verification, and expired verification-token rejection tests in `apps/server/src/auth.test.ts`.
- Run `bun test apps/web/src/authorization-resume.test.ts` directly (not wired into `apps/web/package.json`) to verify `verificationCallback()` query stripping.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `ENROLL-01` | Doctor passed; development signup enabled; unique `@example.test` email and valid username. | Open `/sign-up`, fill valid `Name`, `Username`, `Email address`, `Password`, activate `Continue`. | Page shows `If this email can be enrolled, check your inbox for next steps.` and Mailpit reports the expected message is present. | Browser (WebKit) | Empty-form screenshot/snapshot; identity-free result region; `proof.txt` noting only the Mailpit-presence boolean. | Generic success message alone does not prove account creation; Mailpit check is mandatory. |
| `ENROLL-02` | Doctor passed; `/sign-up` open. | Attempt submission with invalid username (hyphen or < 3 chars), short password (< 8 chars), or reserved username (`admin`). | Client-side validation blocks pattern/length violations; server rejects reserved usernames with HTTP `4xx` and portal displays `Registration failed. Check your details or try a different username or email.`. | Browser (WebKit) | Cleared-form error screenshot/snapshot; sanitized method/path/status note; `proof.txt` entry. | None in local development. |
| `ENROLL-03` | Doctor passed; `ENROLL-01` already created a disposable account in this run. | Submit `/sign-up` again with the same email or same username (e.g., uppercase variant). | Request fails (`4xx`) and portal displays the generic alert `Registration failed. Check your details or try a different username or email.` without identifying which field collided. | Browser (WebKit) / Automated integration test | Cleared-form error screenshot/snapshot; sanitized status note; `proof.txt` entry. | Note: existing `sign-up` form shows an error alert on non-OK HTTP responses rather than the generic success text. |
| `ENROLL-04` | `ENROLL-01` completed; the local Mailpit search API confirms a message is present. | Retrieve the link in transient memory and navigate to it in the same Eval operation and browser context. | Browser redirects to `/sign-in?verified=1` and displays `Email verified. You can now sign in.`. | Browser (WebKit) + Mailpit API presence boolean | Post-redirect `/sign-in?verified=1` snapshot/screenshot with no identity or token; `proof.txt` recording only presence and safe status. | Never inspect Mailpit UI or capture its results, message content, or raw verification link. |
| `ENROLL-05` | `ENROLL-04` verified the disposable identity. | Sign in on `/sign-in` with the newly verified identity's credentials (see [`SIGNIN-01`](./sign-in.md)). | Central SSO Session becomes active (`Central SSO Session active` and non-null `GET /api/auth/get-session`). | Browser (WebKit) + read-only HTTP check | Redacted active-session snapshot; identity-free result screenshot; `proof.txt` entry. | Proves local development enrollment only, not production invitation policy. |
| `ENROLL-06` | Doctor passed (and `DATABASE_URL` + `TEST_MAILPIT_URL` for expired JWT test). | Send a request with a synthetic invalid token held only in memory (and optionally test replay after verification). | Invalid and expired tokens are rejected (`>= 400`); account remains unverified on invalid/expired link. | HTTP check / Automated integration test | Sanitized query-free path (`/api/auth/verify-email`) and HTTP status only. | Better Auth's default email-verification token is a signed JWT; consumed-link single-use replay rejection is not asserted in `auth.test.ts` and should be reported as `INCONCLUSIVE`/`NOT_RUN` unless explicitly observed. |

## 8. Required evidence

- `proof.txt` entry per executed scenario with Scenario ID, Feature ID (`ENROLL`), verification method, environment, preconditions, expected vs. actual behavior, result state, sanitized artifact paths, and limitations.
- Empty `/sign-up` form screenshot/snapshot, identity-free registration status, clean `/sign-in?verified=1` status, and cleared-form error snapshots/screenshots. Never capture a filled form.
- For Mailpit, record only a boolean/status that the expected message appeared; never record its subject or any other message data.
- Never capture or record Mailpit search results, inbox rows, recipient addresses, message bodies, verification URLs, verification tokens, passwords, or raw `get-session` payloads.

## 9. Related implementation files

- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Enrollment` component, `/sign-up` submission, `x-enrollment-invitation` forwarding)
- [apps/web/src/routes/sign-up.tsx](../../../../apps/web/src/routes/sign-up.tsx)
- [apps/web/src/authorization-resume.ts](../../../../apps/web/src/authorization-resume.ts) (`verificationCallback`)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`emailVerification`, `username` plugin validator, `rateLimit`, `databaseHooks.user.create.before`)
- [apps/server/src/enrollment-invitation.ts](../../../../apps/server/src/enrollment-invitation.ts) (`allowCredentialSignup`)
- [apps/server/src/email.ts](../../../../apps/server/src/email.ts) (`createEmailSender`)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`user`, `verification` tables)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`accepts open credential registration and rejects duplicate usernames`, `verifies open registration before username and email sign-in`, `rejects expired email verification and password reset tokens through public HTTP`).
- [apps/server/src/email.test.ts](../../../../apps/server/src/email.test.ts) (Mailpit vs. Resend transport unit tests).
- [apps/web/src/authorization-resume.test.ts](../../../../apps/web/src/authorization-resume.test.ts) (`verificationCallback` unit tests — run directly with `bun test apps/web/src/authorization-resume.test.ts`; not included in `apps/web/package.json`).

## 11. Gotchas and security boundaries

- **Generic success text is not proof of account creation**: Confirm only that the expected message is present in Mailpit before claiming enrollment succeeded; do not inspect its subject or body.
- **Development vs. production**: The disposable local Compose stack runs `NODE_ENV=development` with open signup and Mailpit. It does not prove production invitation enforcement ([`INVITE`](./invitation-enrollment.md)) or Resend delivery ([`PRODREADY`](./production-readiness.md)).
- **Username constraints**: Only `3`–`30` letters, numbers, and underscores are accepted; hyphens are invalid, casing is normalized to lowercase, and `admin`, `api`, `auth`, `root`, `support`, and `www` are rejected.
- **Mailpit link navigation**: Never use Mailpit UI or an element `href` read that returns a link to tool output. Retrieve the link through the API into transient memory, navigate within the same Eval operation, and discard the link before returning any result.
- **Email verification token replay**: `auth.test.ts` verifies expired HS256 JWT verification tokens, not single-use consumption of a verification link. Do not claim consumed-link rejection unless directly verified.

## 12. Out-of-scope behavior

- Production invitation issuance, consumption, and uninvited rejection (covered in [`INVITE`](./invitation-enrollment.md)).
- Password reset and account recovery (covered in [`RECOV`](./recovery.md)).
- OIDC authorization restart after enrollment interruption (covered in [`OIDCAUTH`](./oidc-authorization.md)).
- Resend production email delivery readiness (covered in [`PRODREADY`](./production-readiness.md)).
