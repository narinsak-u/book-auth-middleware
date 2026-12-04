# Recover an account

An account owner requests a reset link by email and chooses a replacement password through the emailed link.

## Sub-features

- `request`: Request a password-reset email.
- `reset`: Set a new password from a valid reset link.
- `return`: Return to sign-in after completion while preserving a safe local return path.

## How to get to it (user POV)

- Activate `Forgot your password?` from `/sign-in`.
- Open `/forgot-password` directly.
- Follow a password-reset link to `/reset-password`.

## Driving it with browser

Preconditions: run Doctor. For a complete reset, use a verified local identity with a known password and access to local Mailpit. Do not reset an account unless this run created it.

- `request` — Open `http://localhost:8080/forgot-password`; enter the test identity's `Email address`; activate `Send reset link`. Verify `If an account matches that email address, a reset link will arrive shortly.` and capture action/result evidence. Inspect Mailpit for the reset message.
- `reset` — Open the reset link from Mailpit in the same browser context. Enter and confirm a new password using the page's accessible labels; submit. Verify the completion state, then sign in with the new password and confirm the active Central SSO Session. Save the action, result, and session proof.
- `return` — Use a same-origin return path during the request, follow it through reset, and verify the resulting URL. For an external or protocol-relative return path, verify the app falls back to `/sign-in`.

## Gotchas

- Request success is deliberately generic whether or not an account matches. Mailpit is the side-effect proof.
- Reset links expire and are single-use. Request a fresh link after an expired or consumed token.
- No database edits or direct token generation; drive the email flow.
