# Central Identity verification map

This directory maps user-facing Central Identity journeys. Read this index before driving; use the matching feature file and report only entry points actually covered.

## Baseline preconditions

- Launch one disposable Compose project using `../SKILL.md`; save its `RUN_ID` and `PROJECT` in the shell.
- Run Doctor and require API/database readiness, expected OIDC issuer, responding sign-in page, and all project services running.
- Use only the run's `http://localhost:8080` portal, `http://localhost:8025` Mailpit, and its own named database volume.
- Never attach to an existing instance, reuse its database, or run two stacks together; host ports 8080 and 8025 are fixed.
- Store action-and-result proof in `verification-evidence/$RUN_ID/`; teardown must preserve it.

## Driving conventions

- Start each feature from a clean run unless its preconditions state otherwise.
- Drive browser paths with `browser` in Eval, a fresh managed Chromium tab, and accessible labels/roles. Do not borrow a user tab.
- Capture the initial and resulting ARIA snapshots plus screenshots. For mutations, also inspect the side effect through a read-only view such as Mailpit.
- Use only unique `@example.test` identities and local Mailpit. No production credentials or real email provider.
- Report blocked journeys with the attempted entry point and missing precondition. Never claim another path covered it.

## Features

- [Sign in](./sign-in.md): credential sign-in and failure state.
- [Enroll an identity](./enrollment.md): registration and email verification.
- [Recover an account](./recovery.md): password-reset request and reset-link completion.
- [Authorize an RP](./oidc-authorization.md): Central Identity authorization for a registered relying party.
