# Central Identity verification maintenance

## Outcome

**Blocked.** Source review covered every registered map, and live checks covered central-only features where safe prerequisites existed. Some scenarios remain unverified; RP and production-shaped paths are blocked. Reflect approval is required before any skill edits. No skill/product files or PRs changed.

## Source review

A fresh one-agent-per-map source pass covered all 11 registered maps. Findings:

- `sign-in.md` and `provider-linking.md`: `/api/auth/config` also returns `identityDeletionEnabled`; both maps should document the complete response.
- `enrollment.md`: core flow matches; tests omit duplicate-email/generic-error behavior, reserved usernames/server-side blank names, and invalid synthetic tokens.
- `session-management.md`: `SESS-06` says identity-disable CLI lacks tests, but `auth.test.ts:1472-1592` runs `disable-central-identity.ts` and checks session/token revocation. Sign-out is `SESS-04`.
- `recovery.md`: related implementation references omit `apps/server/src/profile-email-change.ts`; live replay POST and pre-reset-cookie revocation checks were not run.
- `provider-linking.md`: Better Auth `unlink-account` is exposed and tested at `apps/server/src/auth.test.ts:1022`; no portal/CLI unlink control exists.
- `invitation-enrollment.md`: hook line references are stale; current hook is `apps/server/src/auth.ts:136-163`. Unit policy tests do not cover database atomicity, expiry, replay, or normalization; issuance is absent.
- `oidc-authorization.md`: source claims match; OIDC-07 remains unautomated.
- `oidc-token-exchange.md`: a test reference is stale; the positive exchange test exists at `apps/server/src/auth.test.ts:1072-1164` but was not run. Signature, expiry, nonce, PKCE mismatch, wrong-secret, replay, and invalid/missing Bearer checks remain unverified.
- `oidc-client-management.md`: generic provisioning defaults to `openid`; localhost callbacks may omit a port; public dynamic-registration rejection lacks a dedicated source test.
- `cross-app-sso.md`: central sign-out and destination-restoration scenario IDs conflict.
- `production-readiness.md`: source mostly matches; PRODREADY-04 has no single test for its full production-runtime matrix. The smoke script cleanup conflicts with the local verification policy.
- Unmapped portal surfaces: display-name editing, email change, avatar upload/removal, approved-client claim disclosure, and identity deletion. Source: `apps/web/src/portal.tsx:13-423` and `apps/server/src/profile-avatar.ts`.
- The unapproved/disabled-client rejection claim in `oidc-authorization.md` is supported.

## Runtime coverage

- Sign-in/enrollment: invalid credentials, valid enrollment/verification, and verified sign-in PASS. `SIGNIN-04` unverified-account rejection was NOT_RUN.
- OIDC: discovery/JWKS and negative client/token checks PASS; client provisioning and disable checks PASS in a later run. Positive `OIDCTOKEN-03` exchange was NOT_RUN. RP authorization/cross-app SSO are BLOCKED without isolated RP infrastructure.
- Profile: display-name save, approved-client disclosure, and valid avatar upload/removal PASS. The first avatar fixture was rejected, but its validity and rejection cause were not established. Email-change request PASS; the post-link confirmation was not submitted, so promotion is INCONCLUSIVE, not a product failure.
- Recovery: generic unknown-user response, reset completion, old-password rejection, and new-password sign-in PASS. The external return fallback subcase PASS. Safe same-origin preservation, protocol-relative fallback, replay POST, and pre-reset-cookie session revocation were not run.
- Session: reload persistence and cookie-less context isolation PASS. `SESS-04` UI state FAIL: the active indicator remained after sign-out until reload. Server-side invalidation via replay of the pre-sign-out cookie was NOT_RUN; the later session GET returned HTTP 429.
- Provider linking: local UI/config hint PASS; external Google/GitHub linking BLOCKED without isolated provider credentials.
- Invitation: `bun test apps/server/src/enrollment-invitation.test.ts` PASS (3 tests, 0 failures). Live uninvited production-runtime rejection BLOCKED because the available smoke cleanup is unsafe under the required resource-ownership rule.
- Cross-app SSO: BLOCKED because Book Bidding and isolated RP databases/client configuration are unavailable. Read in Peace's normal development database was not used.
- Readiness: the fail-fast local Doctor run PASS. Production-shaped smoke was NOT_RUN because the available script performs raw cleanup; PRODREADY-04 is BLOCKED without a safe isolated production-runtime stack. Cutover rehearsal is BLOCKED by missing sibling/legacy fixtures and explicit edge-stop acknowledgement. Actual production verification is operator-only and was not attempted.
- Identity deletion candidate flow: reauthentication form displayed, but no password was submitted and no confirmation screen was reached. Result INCONCLUSIVE; final deletion was not submitted.

## Safety and cleanup

Seven isolated Compose projects were used for this run: six scenario runs and one fail-fast Doctor-only run. The scoped audit checked seven proof files and 109 sanitized evidence references; none were missing. It checked 94 decision-log pointers before the final audit row. Row 3's old pointer is unresolved and superseded by row 11. Row 5's empty signal is superseded by row 13. Earlier audit counts are historical and superseded by this result. The text redaction scan excludes screenshots and the retained transcript. No active-run marker remains.

One synthetic reset URL and its synthetic recipient appeared in tool output when Mailpit exposed the link in an accessible name. No saved evidence file contains either value; the retained transcript does. The managed tab was closed and that exact disposable project was removed. The later recovery run kept the link in memory and did not expose it.

## Approval gate

No verification-skill edits were made. Reflect proposals are pending user approval. A cross-vendor review was unavailable because every configured review lane used OpenAI and panel C had no model. No PR or commit was created.