# Enroll an identity

A visitor creates a Central Identity account, then verifies its email from the local development inbox before using the account.

## Sub-features

- `register`: Submit name, username, email, and password.
- `verify`: Follow the emailed verification link and finish account setup.
- `duplicate`: Reject an email or username already in use.

## How to get to it (user POV)

- Open `/sign-up` directly.
- Activate `Create a Central Identity` from `/sign-in`.
- Follow a valid RP authorization request and choose account creation.

## Driving it with browser

Preconditions: run Doctor. Development signup is enabled; use a unique `verify-$RUN_ID@example.test` email and username, password of at least eight characters, and local Mailpit.

- `register` — Open `http://localhost:8080/sign-up`; capture the form. Fill `Name`, `Username`, `Email address`, and `Password`; activate `Continue`. Verify the page says `If this email can be enrolled, check your inbox for next steps.` and the success message appears. Save action/result evidence.
- `verify` — Open `http://localhost:8025`, locate the verification message for the exact run email, and capture it. Open its verification link in the same managed browser context. Verify the completion/redirect state, then return to `/sign-in` and sign in. Verify the active session and read-only session endpoint; preserve email evidence without exposing credentials.
- `duplicate` — Only after the first registration. Submit a second registration using the same username or email and verify the user-visible registration failure. Do not assert which field exists from the generic response.

## Gotchas

- Production signup requires an invitation; this disposable development stack is not production behavior.
- Registration response is intentionally generic. Check Mailpit for the actual verification email; do not treat the generic success page as a verified account.
- Mailpit is local-only at port 8025. A missing email blocks verification; do not weaken the journey or send real email.
