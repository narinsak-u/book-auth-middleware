# Authorize an RP

A relying party sends a user to Central Identity to approve a registered OIDC authorization request; Central Identity returns an authorization code to the registered callback.

## Sub-features

- `authorize`: Start an OIDC authorization request for an enabled client.
- `callback`: Return a code and the original state to an exact registered callback.
- `resume`: Continue a valid request after Central sign-in or account enrollment.

## How to get to it (user POV)

- Start sign-in from Book Bidding at `http://localhost:5173`.
- Start sign-in from Read in Peace at `http://localhost:3001`.
- Open a valid authorization URL for an enabled client and registered callback.

## Driving it with browser

Preconditions: Central Identity Doctor passes; the separate RP checkout is running and provisioned with an enabled client, exact callback, client secret, and a verified Central Identity test account. Use the documented `docs/local-oauth-sso.md` flow and the RP's browser test from its own checkout for end-to-end RP assertions.

- `authorize` — Start at the RP's sign-in control, not a hand-built authorization URL. Capture the action and the Central `/sign-in` or active-session state. Confirm the request reaches Central Identity with the RP's client ID and registered callback.
- `callback` — Complete the user flow. Verify the browser returns to the exact RP callback with a code and matching state; verify the RP completes its own session. Never capture client secrets or reusable authorization codes in shared proof.
- `resume` — Start an RP flow, sign in to Central Identity, and verify return to the same RP callback. If email verification interrupts the flow, verify restart behavior: only client ID and redirect URI are preserved, and the authorization request itself must restart.

## Gotchas

- This checkout alone cannot prove RP token validation, user mapping, or Application Session creation.
- Both RPs, their databases, client provisioning, and a verified account are required. If missing, report the attempted start and unmet precondition.
- Callback matching is exact; localhost HTTP is development-only. Do not claim production HTTPS behavior from this local run.
- The callback carries an authorization code, not the RP client secret. Do not put client secrets in the browser.
