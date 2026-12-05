# Password Recovery (`RECOV`)

## 1. Purpose

Verify Central Identity's self-service password-recovery workflow: requesting a reset email without disclosing account existence, delivering the one-time reset link through local Mailpit, completing a password change, revoking prior Central SSO Sessions, rejecting the old password and accepting the new password, rejecting replayed/invalid/expired reset tokens, and sanitizing post-reset return paths.

Profile email changes are separate from password recovery and are covered in [Central Profile Management](./profile-management.md) (`PROFILE-02`).

## 2. Sub-features

- `RECOV.request` (`request`): Submit an email address on `/forgot-password` and receive a generic confirmation response regardless of whether the email exists.
- `RECOV.reset` (`reset`): Follow the one-time Mailpit reset link to `/reset-password`, set a replacement password, revoke prior Central SSO Sessions, reject the old password, and sign in with the new password.
- `RECOV.replay` (`replay`): Reject replayed, invalid, missing, or expired password-reset tokens.
- `RECOV.return` (`return`): Preserve safe same-origin `returnTo` paths across reset completion and fall back to `/sign-in` for external or protocol-relative URLs.

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /forgot-password` (accepts optional `?returnTo=<path>`).
- Browser portal navigation: `Forgot your password?` link from `/sign-in` (passes `?returnTo=<safe-path>`).
- Browser portal completion: `GET /reset-password` receives a bearer reset token in the URL; never inspect or save that URL while the token is present.
- Local email inbox: Mailpit at `http://localhost:8025` (development) or `http://localhost:8026` (isolated test-production); use its search API for a presence boolean, never the UI or raw message data.
- HTTP API (Better Auth): `POST /api/auth/request-password-reset`, `POST /api/auth/reset-password`.

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md).
- Fresh managed WebKit tab opened via Eval's `browser` tool.
- For `RECOV-02` (unknown identity request): no pre-seeded user required; use a unique nonexistent `missing-$RUN_ID@example.test`.
- For `RECOV-01`, `RECOV-03`, `RECOV-04`, `RECOV-05`, `RECOV-06`: a verified disposable Central Identity created during the **current verification run** (via [`ENROLL`](./enrollment.md)) with a known initial password and access to this run's local Mailpit inbox. **Never reset an account that was not created by the current run.**

## 5. Business rules

- **Generic request response**: `POST /api/auth/request-password-reset` returns identical HTTP status and response text for existing and nonexistent email addresses. `/forgot-password` always displays `If an account matches that email address, a reset link will arrive shortly.` (and toast `Password reset request received.`).
- **Reset email**: Better Auth sends a plain-text message. Keep its contents private; use Mailpit's search API for presence and transient memory only when following the one-time link.
- **Token expiration and single-use**: `resetPasswordTokenExpiresIn` is `3600` seconds (`1` hour). Reset tokens are single-use; replaying a consumed token or submitting an invalid/expired token fails (`>= 400`), and `/reset-password` displays `This reset link is invalid or has expired. Request a new link.`.
- **Missing token UI guard**: Opening `/reset-password` without a `token` query parameter renders `This reset link is invalid or has expired. Request a new link.` and disables the password input and `Set new password` button.
- **Session revocation on reset**: `revokeSessionsOnPasswordReset: true` revokes existing Central SSO Sessions when the password is changed. Existing RP Application Sessions are unaffected (see [`SESS`](./session-management.md)).
- **Password validation**: The Portal reset form declares an HTML minimum length of `8`; do not infer equivalent server-side enforcement from this UI constraint. After completion, the old password is rejected and the new password is accepted.
- **Safe return path (`safeReturnTo`)**: Accepts only parseable paths that resolve to `window.location.origin`, start with `/`, and do not start with `//`. External URLs (`https://attacker.example/...`), protocol-relative URLs (`//attacker.example/...`), or missing values fall back to `/sign-in`. Malformed values can throw in `new URL(value, ...)` before the fallback; this is a source-level product gap, not a verified fallback case.

## 6. Verification procedures

### Browser portal procedure (Level 1)

1. **Unknown identity request (`RECOV-02`)**: Open `/forgot-password`; save the empty-form snapshot and screenshot. Submit a nonexistent synthetic identity and verify the generic success message. Query Mailpit through its search API and reduce the result to an absence boolean without printing the query or response.
2. **Valid reset request (`RECOV-01`)**: With a verified disposable account created in this run, submit the run's test identity on `/forgot-password`. Verify the generic success status and a Mailpit presence boolean; never inspect the UI, message subject, recipient, body, or response JSON. Capture only the identity-free result region, not the filled form.
3. **Reset completion, old-password rejection, new-password acceptance (`RECOV-03`)**: Retrieve the reset link into transient memory and navigate to it in the same Eval operation and browser context. Do not inspect or capture the token-bearing URL or page. Fill `New password` without reading it back, submit, and wait for the safe success status. Navigate to a clean page before capturing identity-free evidence. Verify the old password is rejected and the new password signs in; never return field values, request bodies, or token-bearing URLs.
4. **Reset token replay rejection (`RECOV-04`)**: When running this with `RECOV-03`, keep the reset token only in transient memory across the reset and replay inside the same Eval operation. Return only the HTTP status and clean error status, then discard the token and URL. If the token was not retained for replay, mark `RECOV-04` `NOT_RUN`.
5. **Missing or invalid token (`RECOV-05`)**: Open `/reset-password` without a token and verify the invalid/expired alert and disabled form controls. For an optional negative HTTP check, hold a synthetic random token in local memory and return only the HTTP status; do not print or save the request URL or token.
6. **Return path safety (`RECOV-06`)**:
   - Safe same-origin path: After completing a reset with a safe relative `returnTo`, evaluate the destination in memory and return only whether it remains same-origin and the expected safe path.
   - Unsafe paths: Test external and protocol-relative return paths. Evaluate the result in memory and return only whether it falls back to `/sign-in`; never print or save a raw destination URL.

### HTTP / automated test procedure

- Run `TEST_PROVIDER_URL=http://localhost:8080 TEST_MAILPIT_URL=http://localhost:8025 DATABASE_URL=... bun run --filter @central-identity/server test:integration` to run `auth.test.ts` coverage for generic reset requests, Mailpit link delivery, `returnTo` preservation, password change, token replay rejection, prior session revocation, old/new password sign-in, invalid token rejection, and expired reset token rejection.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `RECOV-01` | Doctor passed; verified disposable account created in this run. | Submit the account's email on `/forgot-password`. | Page shows generic success text; Mailpit search reports a matching message. | Browser (WebKit) + Mailpit API presence boolean | Empty-form screenshot/snapshot; identity-free result region; `proof.txt` with a presence boolean only. | Local Mailpit proves local SMTP delivery only, not production Resend delivery. |
| `RECOV-02` | Doctor passed. | Submit a nonexistent synthetic identity on `/forgot-password` (or `POST /api/auth/request-password-reset`). | Same generic success message and identical HTTP status/body as an existing identity; Mailpit search reports no matching message. | Browser (WebKit) / Automated integration test | Empty-form screenshot/snapshot or sanitized HTTP parity; identity-free status region; Mailpit absence boolean only. | None in local development. |
| `RECOV-03` | `RECOV-01` delivered a reset link to Mailpit; optionally an active Central SSO Session existed prior to reset. | Retrieve and follow the link in transient memory, set a new password, check prior-session revocation, then test old/new password sign-in. | Password changes; prior Central SSO Session returns `null`; old password is rejected; new password establishes an active Central SSO Session. | Browser (WebKit) + read-only HTTP check / Automated integration test | Redacted clean-page snapshot and identity-free result screenshot; sanitized method/path/status and boolean notes only. | Never capture token-bearing pages; existing RP Application Sessions are not revoked. |
| `RECOV-04` | `RECOV-03` retained its reset token transiently for this check. | Replay the consumed token in memory with another new password. | Server rejects replay (`>= 400`); the clean portal shows `This reset link is invalid or has expired. Request a new link.`; password remains the one set in `RECOV-03`. | HTTP check / Automated integration test | Sanitized query-free path and status; clean error status; no URL or token. | Discard the token after the replay request. |
| `RECOV-05` | Doctor passed (and `DATABASE_URL` for expired-token integration test). | Open `/reset-password` without a token; optionally submit a synthetic invalid token held only in memory. | Missing token disables form with alert; invalid and expired tokens return `>= 400`. | Browser (WebKit) + HTTP check / Automated integration test | Missing-token page snapshot/screenshot; sanitized status note only. | Live 1-hour expiry wait is impractical in browser-only runs; expiry is verified via `auth.test.ts` DB timestamp update. |
| `RECOV-06` | Doctor passed; disposable account for full completion or safe return-path fixture. | Request/complete reset with same-origin, external, and protocol-relative return paths; evaluate the resulting destination in memory. | Same-origin relative path is preserved; external and protocol-relative values fall back to `/sign-in`. | Browser (WebKit) / Automated integration test | Boolean/path-category assertions in `proof.txt`; no raw destination URL or tokenized URL. | Keep checks out of token-bearing page state and do not emit `href` or URL values. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`RECOV`), verification method, environment, preconditions, expected vs. actual behavior, result state, sanitized artifact paths, and limitations.
- Empty `/forgot-password` form screenshot/snapshot, clean identity-free status after request and password change, and sanitized status notes for old-password failure and token replay rejection. Never capture a filled form.
- **Strictly excluded from all evidence**: raw passwords (old or new), reset URLs, reset tokens (in URLs, snapshots, screenshots, or logs), Mailpit search results/rows/bodies, message IDs/subjects/recipients, session cookies, and `get-session` payloads.

## 9. Related implementation files

- [apps/web/src/recovery.tsx](../../../../apps/web/src/recovery.tsx) (`ForgotPassword`, `ResetPassword`, `safeReturnTo`)
- [apps/web/src/routes/forgot-password.tsx](../../../../apps/web/src/routes/forgot-password.tsx) and [apps/web/src/routes/reset-password.tsx](../../../../apps/web/src/routes/reset-password.tsx)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`Forgot your password?` link passing `recoveryReturnTo`)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`emailAndPassword.revokeSessionsOnPasswordReset`, `resetPasswordTokenExpiresIn`, `sendResetPassword`)
- [apps/server/src/email.ts](../../../../apps/server/src/email.ts) (`createEmailSender`)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) (`requests password resets without disclosing account existence and rejects replay`, `rejects expired email verification and password reset tokens through public HTTP`, `rejects invalid reset tokens through the public HTTP API`).
- [apps/server/src/email.test.ts](../../../../apps/server/src/email.test.ts) (Mailpit vs. Resend transport unit tests).

## 11. Gotchas and security boundaries

- **Disposable accounts only**: Only reset accounts created during the current verification run; never reset pre-existing or production identities.
- **Tokenized URLs**: `/reset-password` receives a bearer credential in its URL. Never inspect its URL while the token is present or store it in a global variable; keep it local to the operation and discard it after use.
- **Do not forge tokens directly in browser verification**: Drive the user-facing email flow via Mailpit's API and transient memory rather than editing the database, except in the dedicated `auth.test.ts` expiry test.
- **Session boundary**: Password reset revokes Central SSO Sessions (`revokeSessionsOnPasswordReset: true`) but does **not** terminate existing Book Bidding or Read in Peace Application Sessions.
- **Reviewed Recovery is distinct**: Do not confuse self-service password reset with operator Reviewed Recovery (`apps/server/src/recover-identity.ts`), which links a Google/GitHub provider after verifying the old Central password and live provider proof.

## 12. Out-of-scope behavior

- Operator Reviewed Recovery for External Provider linking (covered in [`PROVLINK`](./provider-linking.md)).
- Production Resend delivery and controlled operator email testing (covered in [`PRODREADY`](./production-readiness.md)).
- Relying Party identity-recovery callbacks (`/api/identity-recovery/callback`) inside Book Bidding and Read in Peace (RP-side behavior; see [`CROSSAPP`](./cross-app-sso.md)).
