# Central Profile Management (`PROFILE`)

## 1. Purpose

Verify profile changes and profile-data access from the signed-in Central Identity Portal: display-name editing, verified email changes, profile-avatar upload and removal, disclosure of approved OIDC client claims, and self-service Central Identity deletion.

All five surfaces live in the authenticated Portal at `/`. This map does not imply user consent or an opt-out for approved OIDC claims. Password reset is separate (`RECOV`); provider linking and provider-based reauthentication are separate (`PROVLINK`).

## 2. Sub-features

- `PROFILE.name`: Change the signed-in Central Identity display name.
- `PROFILE.email`: Request a new email address and promote it only after same-session verification.
- `PROFILE.avatar`: Upload, inspect, and remove the signed-in identity's profile avatar.
- `PROFILE.claims`: Show which approved first-party OIDC clients may receive each profile claim.
- `PROFILE.deletion`: Reauthenticate, explicitly confirm, and delete an eligible Central Identity when the runtime enables deletion.

## 3. User-facing and HTTP entry points

- Authenticated Portal: `GET /` renders display name, email change, avatar, approved-client disclosure, and identity deletion controls.
- Configuration: `GET /api/auth/config` returns both `oauthEnabled` and `identityDeletionEnabled`.
- Display name: Better Auth `POST /api/auth/update-user`.
- Email change: `GET /api/auth/portal/email-change/methods`, `POST /api/auth/portal/email-change/request`, and `POST /api/auth/portal/email-change/verify`.
- Avatar: `GET`, `POST`, and `DELETE /api/auth/portal/avatar`.
- Approved client disclosure: `GET /api/auth/portal/approved-clients`.
- Identity deletion: `GET /api/auth/portal/identity-deletion/methods`, `POST /api/auth/portal/identity-deletion/request`, and `POST /api/auth/portal/identity-deletion/confirm`.
- Approved picture retrieval by a connected client: `GET /api/auth/oauth2/picture/:subject` with an authorized Bearer access token.

## 4. Preconditions

- For Portal checks, launch the disposable Compose stack and pass Doctor. Use a verified identity created in the current run.
- Email-change verification uses this run's Mailpit message and the same browser session that requested the change. Do not use an existing account or a real recipient.
- The enclosing `auth.test.ts` public HTTP group requires `TEST_PROVIDER_URL`; DB-backed profile tests additionally require `DATABASE_URL` and local Mailpit. Profile HTTP tests also require `TEST_PROFILE_HTTP=true`; provider-proof cases use `TEST_PROFILE_SOCIAL_HTTP=true` with the test's mocked provider boundary.
- Avatar upload/removal tests require `DATABASE_URL` and Mailpit.
- Identity deletion is enabled when `NODE_ENV` is `development` or `test`, or in `test-production` (`NODE_ENV=production` and `TEST_PRODUCTION=true`). It is disabled in real production. Do not override production settings to run a local check.
- Provider-based email-change or deletion reauthentication requires a previously linked, configured provider. Without a safe provider fixture, mark that subcase `BLOCKED`; credential reauthentication remains independently testable.

## 5. Business rules

- **Display name**: The Portal trims the submitted name and refuses blank values. The `update-user` call may change the name, not another user's ID, image, username, or display username. Connected applications receive updated claims on a later authorization; existing RP Application Sessions do not refresh automatically.
- **Email change**: The current identity must be verified and enabled. Reauthentication uses the current password or a linked, configured provider whose link predates the current Central SSO Session. The new address is trimmed and lowercased, must be valid and unused, and does not replace the current email until the verification link is confirmed in the requesting Central SSO Session. The verification link is single-use and session-bound. The old address remains active if verification fails or expires.
- **Avatar**: The signed-in Portal can upload one JPEG, PNG, or WebP image up to 2 MiB, or remove it. The server checks the declared media type against the image signature, rejects multi-page images, and stores a normalized WebP image no larger than 512 by 512. Mutations require the configured Portal `Origin`; the status endpoint requires a Central SSO Session.
- **Approved-client disclosure**: The signed-in Portal lists enabled clients with `skipConsent=true` and the `openid` scope. Each displayed claim is true only when both the required OAuth scope and the client's approved claim list include it. This is operator-approved access, not user consent or an opt-out. The endpoint returns names and booleans, not profile claim values, and uses `Cache-Control: no-store`.
- **Approved picture access**: UserInfo includes `picture` only when an active, unrevoked access grant includes `profile` and the client approved the `picture` claim. The picture endpoint requires that Bearer grant. Missing avatar returns `404`; an unapproved picture claim returns `403`; invalid or disabled grants return `401`.
- **Identity deletion**: The Portal exposes deletion only when `identityDeletionEnabled` is true. A fresh same-session proof is required, followed by the exact phrase `DELETE CENTRAL IDENTITY`. Confirmation erases the Central Profile, credentials/provider links, Central SSO Sessions, grants, consent, verification records, profile-change audit, and UserInfo access audit. OIDC clients owned by that identity are detached. A subject-only tombstone remains for `90 days - 1 hour`; connected applications' users, data, and Application Sessions are not deleted. Real production keeps deletion disabled pending retention review.

## 6. Verification procedures

### Portal procedure

1. Sign in with a verified disposable identity. Capture only empty or identity-free Portal regions; never save a snapshot or screenshot containing an email, password, deletion proof, or verification URL.
2. **Display name (`PROFILE-01`)**: Save a non-empty name, confirm the safe success status, and verify the active session reports the updated name. Do not record the submitted name.
3. **Email change (`PROFILE-02`)**: Request an unused synthetic address using password proof. Use the Mailpit search API for a presence boolean; retrieve the verification link only in transient memory and navigate to it in the same Eval operation and browser session. Never inspect the Mailpit UI or expose the message row, message body, link, token, or URL. Confirm the change and verify the active identity now uses the new address without recording it. If confirmation is not submitted, report the scenario `INCONCLUSIVE`.
4. **Avatar upload (`PROFILE-03`)**: Upload a valid synthetic image. Confirm the status becomes `hasAvatar: true` and the Portal shows its safe success message. Do not save the image or its binary data as evidence.
5. **Avatar removal (`PROFILE-04`)**: Remove the avatar, confirm `hasAvatar: false`, and, if checking OAuth picture retrieval, record only the status code. Never record the access token or picture URL.
6. **Approved-client disclosure (`PROFILE-05`)**: Confirm the Portal shows each application's name and claim labels. In HTTP or test assertions, record only the client count and claim booleans; do not record user profile values, secrets, tokens, or raw response bodies.
7. **Identity deletion (`PROFILE-06`)**: Only in a disposable runtime where the config reports deletion enabled, verify the reauthentication and confirmation steps using a disposable identity. Do not submit final deletion unless it is within the requested verification scope. If the flow stops before confirmation, record `INCONCLUSIVE`; if deletion is disabled, record `BLOCKED` with the production gate.

### Automated integration coverage

`apps/server/src/auth.test.ts` contains DB-gated coverage for signed-in profile and approved-claim disclosure, email-change verification, provider proof, avatar upload and retrieval, and identity deletion. It also has a sessionless `401` check for profile editing and approved-client disclosure. The profile/social/avatar/deletion tests are not proof of runtime coverage unless the required test command ran successfully in this run. Keep test results separate from browser runtime results.

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `PROFILE-01` | Doctor passed; verified disposable identity signed in. | Save a non-empty display name; attempt a blank name or update a protected field. | Valid name is trimmed and saved; blank or protected-field update is rejected; no other identity changes. | Browser (WebKit) / DB-gated integration test | Safe success/error status and boolean assertions only; no name or identity. | Existing RP Application Sessions do not update automatically. |
| `PROFILE-02` | Verified disposable identity, current Central SSO Session, unused synthetic address, local Mailpit. | Reauthenticate, request email change, then confirm the one-time link in the same session. | Current email remains active until verification; successful confirmation promotes the new address, consumes the token, and keeps the same active session. | Browser (WebKit) + Mailpit presence check / DB-gated integration test | Mailpit-presence boolean, clean confirmation status, and session-state boolean only. | Provider-proof path is blocked without a safe configured provider fixture; unsubmitted confirmation is `INCONCLUSIVE`. |
| `PROFILE-03` | Doctor passed; signed-in disposable identity; valid local image fixture. | Upload a supported image within the 2 MiB limit. | Server returns success and Portal status reports an avatar; stored image is normalized WebP. | Browser / DB-gated integration test | Upload status and `hasAvatar` boolean only; no image file or response body. | Do not treat a rejected fixture as a product failure until fixture validity is established. |
| `PROFILE-04` | `PROFILE-03` completed; an approved picture grant is available if checking OAuth retrieval. | Remove the avatar and query its status; optionally request the old picture resource with the still-valid approved grant. | Portal reports no avatar; old picture resource returns `404`. | Browser / HTTP / DB-gated integration test | `hasAvatar` boolean and status code only. | Picture endpoint checks the current grant and approved `picture` scope/claim. |
| `PROFILE-05` | Doctor passed; signed-in disposable identity; test clients with controlled scope/claim rows for integration assertions. | Load the Portal access section and optionally query `/api/auth/portal/approved-clients`. | Only enabled `skipConsent` clients with `openid` are listed; claim booleans reflect both scope and approved claim; no profile values or secrets are returned. | Browser / HTTP / DB-gated integration test | Client count and claim booleans only; no raw JSON. | The list reports operator approval; users cannot revoke or edit these approvals in the Portal. |
| `PROFILE-06` | Disposable test runtime with `identityDeletionEnabled=true`; eligible disposable identity and current session. | Reauthenticate, request deletion, then confirm in the same session using the exact phrase. | Identity data and grants are erased, Central sessions end, owned OIDC clients are detached, and a time-limited subject tombstone remains; RP-owned users and sessions remain. | Browser / DB-gated integration test | Status booleans and sanitized HTTP codes only; no password, proof token, confirmation token, email, or database rows. | Real production disables this flow. Do not infer deletion success from opening the form or reaching the proof step. |

## 8. Required evidence and security boundaries

- Record source inspection, automated test results, and runtime results separately.
- Record one scenario entry with Feature ID `PROFILE`, environment, prerequisites, actual result, sanitized evidence paths, and limitations.
- Historical evidence uses the legacy scenario ID `IDENTITYDELETE` for a deletion preflight. Its prior `INCONCLUSIVE` result records no password submission and no confirmation screen; it does not show deletion side effects. Retain that status and do not relabel it as a `PROFILE-06` runtime pass.
- Never capture profile form values, email addresses, passwords, image data, email contents, message rows, one-time links, OAuth tokens, deletion proofs, or raw profile/disclosure responses.
- For email delivery, use the Mailpit-safe process in [`../SKILL.md`](../SKILL.md); only a boolean/status result belongs in evidence.

## 9. Related implementation files

- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (`DisplayName`, `ProfileEmail`, `ProfileAvatar`, `ApprovedClientAccess`, `IdentityDeletion`)
- [apps/server/src/index.ts](../../../../apps/server/src/index.ts) (`GET /api/auth/config`, approved-clients, avatar and picture routes)
- [apps/server/src/profile-email-change.ts](../../../../apps/server/src/profile-email-change.ts) (reauthentication, pending verification, same-session promotion)
- [apps/server/src/profile-avatar.ts](../../../../apps/server/src/profile-avatar.ts) and [apps/server/src/avatar-image.ts](../../../../apps/server/src/avatar-image.ts) (upload, removal, normalization)
- [apps/server/src/userinfo-access-audit.ts](../../../../apps/server/src/userinfo-access-audit.ts) (approved claims, picture access, access audit)
- [apps/server/src/profile-identity-deletion.ts](../../../../apps/server/src/profile-identity-deletion.ts) (fresh proof, deletion, tombstone)
- [apps/server/src/profile-change-audit.ts](../../../../apps/server/src/profile-change-audit.ts) (profile-change events)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`identityDeletionEnabled`, plugin registration, email-change and deletion plugins)
- [packages/db/src/schema.ts](../../../../packages/db/src/schema.ts) (`userAvatar`, profile audits, `subjectTombstone`)

## 10. Related automated tests

- [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts): `requires a Central SSO Session to edit a display name or read approved client access`; `edits the signed-in profile, audits the change and discloses current OIDC access`; `changes a verified profile email only after password proof and same-session verification`; `checks provider proof for email changes and deletion without linking or accepting matching email`; `uploads and privately serves Central Profile avatars`; `deletes Central Identity only after fresh same-session proof and explicit confirmation`.

## 11. Out-of-scope behavior

- Credential sign-in, registration, password reset, and Central SSO Session lifecycle (`SIGNIN`, `ENROLL`, `RECOV`, `SESS`).
- External Provider enrollment, linking, and operator Reviewed Recovery (`PROVLINK`).
- OIDC protocol validation and RP Application Sessions (`OIDCTOKEN`, `CROSSAPP`).
- Production deletion, production Resend delivery, and operator-approved retention changes (`PRODREADY`).
