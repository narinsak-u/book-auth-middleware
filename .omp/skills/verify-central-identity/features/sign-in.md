# Sign in

Users authenticate to Central Identity with a verified account's username/email and password, or with an already-linked configured external provider.

## Sub-features

- `password`: Sign in with username/email and password.
- `provider`: Continue with a linked Google or GitHub account when configured.
- `failure`: Show a safe error when credentials are rejected.
- `session`: Show the active Central SSO Session and provide sign-out after success.

## How to get to it (user POV)

- Open `/sign-in` directly.
- Follow an RP's OIDC authorization redirect; the central sign-in page preserves a valid authorization request.
- Open `/` with an existing Central SSO Session to reach its session panel.

## Driving it with browser

Preconditions: run Doctor. For success, use a verified local test identity whose password is known. For `failure`, a unique nonexistent `verify-$RUN_ID@example.test` identity needs no seed data.

- `failure` — Open `http://localhost:8080/sign-in`; save the initial snapshot and screenshot. Fill accessible labels `Username or email` and `Password` with `verify-$RUN_ID@example.test` and a unique invalid value; activate `Sign in`. Wait for the alert and capture the resulting snapshot/screenshot. Confirm a failed auth request in `tab.requests()`; do not use an internal setter or create a test-only account.
- `password` — Enter the verified test account's email and password, activate `Sign in`, and wait for the session panel with `Central SSO Session active` and the account email. Save before/action/result evidence and verify the session using a read-only `GET /api/auth/get-session` request in the same browser context.
- `provider` — Only when the provider is configured and an account is already linked. Activate the matching `Continue with Google` or `Continue with GitHub`, finish the provider's real login/consent flow, then verify the active session. If credentials or a linked provider are unavailable, report blocked.
- `session` — With a verified session, activate `Sign out`; verify the signed-out page and that `GET /api/auth/get-session` returns no active session. Do not infer RP logout behavior from this page.

## Gotchas

- New accounts require verified email before sign-in.
- Social sign-in controls appear only for configured providers; matching email does not link accounts.
- Central sign-out does not terminate existing RP Application Sessions.
- Failed sign-in covers the rejected-credentials path only, not successful authentication.
