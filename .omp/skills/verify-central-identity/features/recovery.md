# Password Recovery (`RECOV`)

## 1. Purpose

Verify Central Identity's self-service password-recovery workflow: requesting a reset email without disclosing account existence, delivering the one-time reset link through local Mailpit, completing a password change, revoking prior Central SSO Sessions, rejecting the old password and accepting the new password, rejecting replayed/invalid/expired reset tokens, and sanitizing post-reset return paths.

Operator-assisted **Reviewed Recovery** for linking an External Provider to an existing Central Identity (`bun run recover:identity`) is documented in [External Provider Linking](./provider-linking.md) (`PROVLINK`).

## 2. Sub-features

- `RECOV.request` (`request`): Submit an email address on `/forgot-password` and receive a generic confirmation response regardless of whether the email exists.
- `RECOV.reset` (`reset`): Follow the one-time Mailpit reset link to `/reset-password`, set a replacement password, revoke prior Central SSO Sessions, reject the old password, and sign in with the new password.
- `RECOV.replay` (`replay`): Reject replayed, invalid, missing, or expired password-reset tokens.
- `RECOV.return` (`return`): Preserve safe same-origin `returnTo` paths across reset completion and fall back to `/sign-in` for external or protocol-relative URLs.

## 3. User-facing and operator-facing entry points

- Browser portal: `GET /forgot-password` (accepts optional `?returnTo=<path>`).
- Browser portal navigation: `Forgot your password?` link from `/sign-in` (passes `?returnTo=<safe-path>`).
- Browser portal completion: `GET /reset-password?token=<one-time-token>&returnTo=<path>` (reached by following the emailed reset link).
- Local email inbox: Mailpit UI at `http://localhost:8025` (development) or `http://localhost:8026` (isolated test-production).
- HTTP API (Better Auth): `POST /api/auth/request-password-reset`, `POST /api/auth/reset-password`.

## 4. Preconditions

- Baseline disposable Compose stack launched and verified with Doctor per [`../SKILL.md`](../SKILL.md).
- Fresh managed WebKit tab opened via Eval's `browser` tool.
- For `RECOV-02` (unknown identity request): no pre-seeded user required; use a unique nonexistent `missing-$RUN_ID@example.test`.
- For `RECOV-01`, `RECOV-03`, `RECOV-04`, `RECOV-05`, `RECOV-06`: a verified disposable Central Identity created during the **current verification run** (via [`ENROLL`](./enrollment.md)) with a known initial password and access to this run's local Mailpit inbox. **Never reset an account that was not created by the current run.**

## 5. Business rules

- **Generic request response**: `POST /api/auth/request-password-reset` returns identical HTTP status and response text for existing and nonexistent email addresses. `/forgot-password` always displays `If an account matches that email address, a reset link will arrive shortly.` (and toast `Password reset request received.`).
- **Reset email**: Better Auth sends a plain-text message with subject `Reset your Central Identity password` and text `Reset your password using this one-time link: <url>`.
- **Token expiration and single-use**: `resetPasswordTokenExpiresIn` is `3600` seconds (`1` hour). Reset tokens are single-use; replaying a consumed token or submitting an invalid/expired token fails (`>= 400`), and `/reset-password` displays `This reset link is invalid or has expired. Request a new link.`.
- **Missing token UI guard**: Opening `/reset-password` without a `token` query parameter renders `This reset link is invalid or has expired. Request a new link.` and disables the password input and `Set new password` button.
- **Session revocation on reset**: `revokeSessionsOnPasswordReset: true` revokes existing Central SSO Sessions when the password is changed. Existing RP Application Sessions are unaffected (see [`SESS`](./session-management.md)).
- **Password validation**: `New password` requires at least `8` characters. After completion, the old password is rejected and the new password is accepted.
- **Safe return path (`safeReturnTo`)**: Accepts only paths that resolve to `window.location.origin`, start with `/`, and do not start with `//`. External URLs (`https://attacker.example/...`), protocol-relative URLs (`//attacker.example/...`), or missing values fall back to `/sign-in`.

## 6. Verification procedures

### Browser portal procedure (Level 1)

1. **Unknown identity request (`RECOV-02`)**: Open `http://localhost:8080/forgot-password`; save empty-form snapshot and screenshot. Submit a nonexistent `missing-$RUN_ID@example.test` via `Send reset link`. Verify the generic message `If an account matches that email address, a reset link will arrive shortly.` appears and confirm no reset email for that address appears in Mailpit.
2. **Valid reset request (`RECOV-01`)**: With a verified disposable account created in this run (optionally signed in on a separate check to observe session revocation), open `http://localhost:8080/forgot-password?returnTo=%2Fsign-in%3Ffrom%3Drecovery` (or direct `/forgot-password`). Submit the run's test email via `Send reset link`. Verify the generic success message and confirm Mailpit (`http://localhost:8025`) received `Reset your Central Identity password`. Do not capture the Mailpit row, recipient, body, or reset URL.
3. **Reset completion, old-password rejection, new-password acceptance (`RECOV-03`)**: Follow the reset link from Mailpit in the same managed browser context without logging or saving its URL (if `target="_blank"` does not open a managed tab, read its `href` via the browser element API and navigate the current tab directly; never print or save the URL). Do not screenshot or snapshot `/reset-password` while the URL contains `token=`. Fill `New password` with a new `>= 8`-character password and activate `Set new password`. Verify `Your password has been changed. Sign in with your new password.` appears. Follow `Return to sign in` (without capturing any tokenized URL), confirm old password fails on `/sign-in`, then sign in with the new password and confirm `Central SSO Session active` plus non-null `GET /api/auth/get-session`.
4. **Reset token replay rejection (`RECOV-04`)**: Re-open the already-used reset link (or re-submit the consumed token via `POST /api/auth/reset-password` in memory without saving the token) and attempt to set another password. Verify the request fails (`>= 400`) and the portal shows `This reset link is invalid or has expired. Request a new link.`.
5. **Missing or invalid token (`RECOV-05`)**: Open `http://localhost:8080/reset-password` (no token) and verify the invalid/expired alert and disabled form controls. Optionally call `POST /api/auth/reset-password` with a synthetic random UUID token and confirm HTTP `>= 400`.
6. **Return path safety (`RECOV-06`)**:
   - Safe same-origin path: After completing a reset requested with `?returnTo=%2Fsign-in%3Fverified%3D1` (or similar safe relative path), confirm the `Return to sign in` button links to that exact same-origin path.
   - Unsafe paths: Open `/forgot-password?returnTo=https%3A%2F%2Fattacker.example%2Fphish` and `/forgot-password?returnTo=%2F%2Fattacker.example%2Fphish` (or complete a reset / inspect `/reset-password` after completion with those `returnTo` values) and verify the destination falls back to `/sign-in` (never an external origin).

### HTTP / automated test procedure

- Run `TEST_PROVIDER_URL=http://localhost:8080 TEST_MAILPIT_URL=http://localhost:8025 DATABASE_URL=... bun run --filter @central-identity/server test:integration` to run `auth.test.ts` coverage for generic reset requests, Mailpit link delivery, `returnTo` preservation, password change, token replay rejection, prior session revocation, old/new password sign-in, invalid token rejection, and expired reset token rejection.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `RECOV-01` | Doctor passed; verified disposable account created in this run. | Submit the account's email on `/forgot-password`. | Page shows generic success text; Mailpit receives `Reset your Central Identity password`. | Browser (WebKit) | Empty-form screenshot/snapshot; redacted post-request snapshot; `proof.txt` confirming Mailpit receipt (no row/body/link). | Local Mailpit proves local SMTP delivery only, not production Resend delivery. |
| `RECOV-02` | Doctor passed. | Submit a nonexistent `missing-$RUN_ID@example.test` on `/forgot-password` (or `POST /api/auth/request-password-reset`). | Same generic success message and identical HTTP status/body as an existing identity; no reset email sent to Mailpit. | Browser (WebKit) / Automated integration test | Redacted post-request snapshot or sanitized HTTP parity note; `proof.txt` entry. | None in local development. |
| `RECOV-03` | `RECOV-01` delivered a reset link to Mailpit; optionally an active Central SSO Session existed prior to reset. | Follow Mailpit reset link, set a new password, confirm prior session is revoked, try old password (expect rejection), then sign in with new password. | Password changes; prior Central SSO Session returns `null`; old password rejected; new password establishes active Central SSO Session. | Browser (WebKit) + read-only HTTP check / Automated integration test | Redacted post-sign-in snapshot and identity-free result screenshot; sanitized method/path/status notes; `proof.txt` entry. | Never capture `/reset-password` URLs or screenshots containing a reset token; existing RP Application Sessions are not revoked. |
| `RECOV-04` | `RECOV-03` consumed a reset token. | Replay the consumed reset link/token with another new password. | Server rejects replay (`>= 400`); portal displays `This reset link is invalid or has expired. Request a new link.`; password remains the one set in `RECOV-03`. | Browser (WebKit) / Automated integration test | Sanitized method, query-free path (`/api/auth/reset-password`), and HTTP error status; error region snapshot without URL/token; `proof.txt` entry. | Token must be kept only in transient memory and deleted in Cleanup. |
| `RECOV-05` | Doctor passed (and `DATABASE_URL` for expired-token integration test). | Open `/reset-password` with no token; submit a random invalid token to `POST /api/auth/reset-password`; test expired token via `auth.test.ts`. | Missing token disables form with alert; invalid and expired tokens return `>= 400`. | Browser (WebKit) + HTTP check / Automated integration test | Missing-token page snapshot/screenshot (no token present); sanitized status note in `proof.txt`. | Live 1-hour expiry wait is impractical in browser-only runs; expiry is verified via `auth.test.ts` DB timestamp update. |
| `RECOV-06` | Doctor passed; disposable account for full completion or `/forgot-password` + `/reset-password` inspection. | Request/complete reset with (a) same-origin `returnTo=/sign-in?resume_client_id=...`, (b) external `returnTo=https://attacker.example`, and (c) protocol-relative `returnTo=//attacker.example`. | Same-origin path is preserved on `Return to sign in` (and `redirectTo`); external and protocol-relative values fall back to `/sign-in`. | Browser (WebKit) / Automated integration test | Redacted post-reset destination snapshot (after leaving tokenized URL) and `proof.txt` noting observed `href` fallback to `/sign-in`. | Never save a snapshot or screenshot while `?token=` is in the URL. |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`RECOV`), verification method, environment, preconditions, expected vs. actual behavior, result state, sanitized artifact paths, and limitations.
- Empty `/forgot-password` screenshot/snapshot, redacted request-sent snapshot, clean post-sign-in result region screenshot after password change, and sanitized status notes for old-password failure and token replay rejection.
- **Strictly excluded from all evidence**: raw passwords (old or new), reset URLs, reset tokens (in URLs, snapshots, screenshots, or logs), Mailpit message rows/bodies, session cookies, and `get-session` payloads.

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
- **Tokenized URLs**: `/reset-password?token=...` carries a bearer credential in the query string. Never screenshot the address bar, save raw URLs, or write snapshots containing `token=`. Delete `resetHref` / `resetUrlObject` variables in Cleanup.
- **Do not forge tokens directly in browser verification**: Drive the user-facing email flow via Mailpit rather than editing the database, except in the dedicated `auth.test.ts` expiry test.
- **Session boundary**: Password reset revokes Central SSO Sessions (`revokeSessionsOnPasswordReset: true`) but does **not** terminate existing Book Bidding or Read in Peace Application Sessions.
- **Reviewed Recovery is distinct**: Do not confuse self-service password reset with operator Reviewed Recovery (`apps/server/src/recover-identity.ts`), which links a Google/GitHub provider after verifying the old Central password and live provider proof.

## 12. Out-of-scope behavior

- Operator Reviewed Recovery for External Provider linking (covered in [`PROVLINK`](./provider-linking.md)).
- Production Resend delivery and controlled operator email testing (covered in [`PRODREADY`](./production-readiness.md)).
- Relying Party identity-recovery callbacks (`/api/identity-recovery/callback`) inside Book Bidding and Read in Peace (RP-side behavior; see [`CROSSAPP`](./cross-app-sso.md)).
