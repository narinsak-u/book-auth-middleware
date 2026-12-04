# Cross-application SSO (`CROSSAPP`)

## 1. Purpose

Verify end-to-end Single Sign-On integration across all three independently operated repositories — **Central Identity** (`book-auth-middleware`), **Book Bidding** (`book-bidding`), and **Read in Peace** (`read-in-peace`): RP-initiated OIDC sign-in, Central SSO Session reuse without re-entering credentials, independent RP Application Sessions, localhost cookie isolation, original destination restoration, RP sign-out isolation, Central sign-out boundaries, and unlinked RP Application User protection.

**Central Identity alone cannot verify cross-application SSO.** If either Relying Party checkout, its isolated database, or its provisioned local OIDC Client is unavailable, mark the affected scenarios **BLOCKED**.

## 2. Sub-features

- `CROSSAPP.rp-signin`: Initiate OIDC sign-in from Book Bidding (`http://localhost:5173`), authenticate at Central Identity (`http://localhost:8080`), establish Book Bidding's Application Session, and return to the original requested path.
- `CROSSAPP.sso-reuse`: Visit Read in Peace (`http://localhost:3001`) in the same browser profile and obtain an independent Read in Peace Application Session by reusing the Central SSO Session without re-entering credentials.
- `CROSSAPP.session-isolation`: Confirm Book Bidding, Read in Peace, and Central Identity maintain three independent sessions with distinct non-colliding `localhost` cookie names.
- `CROSSAPP.rp-signout-isolation`: Sign out of one RP and confirm the other RP's Application Session and the Central SSO Session remain active, allowing repeat sign-in to the signed-out RP without credential re-entry.
- `CROSSAPP.central-signout-boundary`: Sign out of Central Identity (`/`) and confirm existing Book Bidding and Read in Peace Application Sessions remain active, while a subsequent new OIDC authorization prompts for credentials again.
- `CROSSAPP.unlinked-rp-rejection`: Confirm an existing unlinked RP Application User cannot be claimed by matching email address alone; access requires an established Identity Link or Reviewed Recovery.

## 3. User-facing and operator-facing entry points

- **Central Identity (`book-auth-middleware`)**: `http://localhost:8080` (issuer `http://localhost:8080/api/auth`, portal `/sign-in` and `/`).
- **Book Bidding (`../book-bidding`)**: `http://localhost:5173`
  - Registered sign-in callback: `http://localhost:5173/api/auth/callback/central-identity`
  - Registered recovery callback (when used): `http://localhost:5173/api/identity-recovery/callback`
  - Documented automated browser test: `bun run test:oidc-browser` (`../book-bidding/scripts/test-oidc-browser.ts`)
- **Read in Peace (`../read-in-peace`)**: frontend `http://localhost:3001`, backend `http://localhost:3000` (proxied via frontend `/api/*`)
  - Registered sign-in callback: `http://localhost:3001/api/auth/callback/central-identity`
  - Registered recovery callback (when used): `http://localhost:3001/api/identity-recovery/callback`

## 4. Preconditions

All three sibling repositories must be present, running, and isolated — **do not run cross-app verification against Central Identity alone**:

1. **Central Identity (`book-auth-middleware`)**:
   - Running at `http://localhost:8080` (issuer `http://localhost:8080/api/auth`, `/health/ready` returns `200`).
   - Separate enabled OIDC Clients provisioned (or retargeted via `bun run retarget:oauth-client bidding` and `bun run retarget:oauth-client reading`) with the exact callbacks above.
   - A dedicated verified local Central Identity test account (never a production account).
2. **Book Bidding (`../book-bidding`)**:
   - Sibling checkout available and running at `http://localhost:5173` against an **isolated database** (never its normal persistent development volume during disposable audits).
   - Configured in its own encrypted backend environment with its own `client_id` and `client_secret` (never in frontend public env vars).
3. **Read in Peace (`../read-in-peace`)**:
   - Sibling checkout available and running (frontend `http://localhost:3001`, backend `http://localhost:3000`) against an **isolated database** (see Gotcha below regarding Read in Peace's PostgreSQL 16 vs. 17.5 volume).
   - Configured in its own encrypted backend environment with its own `client_id` and `client_secret`.
4. **If any of (1)–(3) is unavailable**: Mark `CROSSAPP-01` through `CROSSAPP-07` **BLOCKED**, naming the exact missing repository, service, isolated database, or client provisioning prerequisite.

## 5. Business rules

- **Three independent sessions**: Central Identity owns the **Central SSO Session**; Book Bidding owns its **Application Session**; Read in Peace owns its **Application Session**. No shared reverse proxy and no shared database exist between them.
- **Localhost cookie isolation**: Ports do not isolate cookies on `localhost`. Central Identity uses `central-identity.session_token` in development, and each RP must use distinct session cookie names so cookies never collide or authenticate across apps.
- **SSO reuse**: Once a Central SSO Session exists in the browser profile, initiating OIDC from the second RP redirects through Central Identity, skips credential entry (and skips consent for approved clients), and returns an authorization code so the second RP creates its own independent Application Session.
- **Original destination restoration**: Each RP stores the requested relative destination with its server-side OIDC transaction and restores it after callback completion without accepting arbitrary external return URLs.
- **RP sign-out isolation**: Signing out of Book Bidding ends only Book Bidding's Application Session; Read in Peace's Application Session and the Central SSO Session remain active. Re-initiating sign-in from Book Bidding completes via the existing Central SSO Session without re-entering credentials. Signing out of Read in Peace similarly leaves Book Bidding and Central SSO Session active.
- **Central sign-out boundary**: Signing out at Central Identity (`/`) ends only the Central SSO Session. Existing Book Bidding and Read in Peace Application Sessions remain active until each RP signs out or expires. Any *new* OIDC authorization after Central sign-out requires credential authentication again.
- **No implicit email linking at RPs**: RPs identify users by `(identity_issuer, identity_subject)` via an explicit **Identity Link**. Matching email addresses alone **never** link or grant access to an existing unlinked RP Application User.

## 6. Verification procedures

### Automated cross-app browser test (preferred when all three apps are ready)

From `../book-bidding` (per [`README.md`](../../../../README.md) and [`docs/local-oauth-sso.md`](../../../../docs/local-oauth-sso.md)), with all three services running, provisioned, and backed by isolated databases:

1. Read the dedicated verified test account email and password interactively (never hardcode or commit credentials; never paste into reports):
   ```sh
   read -r -p "Central Identity test email: " CENTRAL_IDENTITY_TEST_EMAIL
   read -r -s -p "Central Identity test password: " CENTRAL_IDENTITY_TEST_PASSWORD
   printf '\n'
   export CENTRAL_IDENTITY_TEST_EMAIL CENTRAL_IDENTITY_TEST_PASSWORD
   BIDDING_OIDC_TEST_ORIGIN=http://localhost:5173 \
     READING_OIDC_TEST_ORIGIN=http://localhost:3001 \
     CENTRAL_IDENTITY_TEST_ORIGIN=http://localhost:8080 \
     bun run test:oidc-browser
   unset CENTRAL_IDENTITY_TEST_EMAIL CENTRAL_IDENTITY_TEST_PASSWORD
   ```
2. Record pass/fail status and covered flows in `proof.txt` without logging credentials, cookies, codes, or tokens. Note that `test:oidc-browser` covers `CROSSAPP-01` through `CROSSAPP-05` (credential sign-in, SSO reuse, independent RP sessions, cookie separation, destination restoration, RP sign-out isolation, and re-authorization without re-entering credentials); it does **not** cover Google/GitHub sign-in, account recovery, or unlinked RP user rejection (`CROSSAPP-07`).

### Manual / managed WebKit cross-app verification (for `CROSSAPP-06` and `CROSSAPP-07`)

1. **Central sign-out boundary (`CROSSAPP-06`)**: With active sessions in Book Bidding, Read in Peace, and Central Identity in the same browser profile, open `http://localhost:8080/` and activate `Sign out of Central Identity`. Verify:
   - Central `GET /api/auth/get-session` returns `null`.
   - Reloading Book Bidding (`http://localhost:5173`) and Read in Peace (`http://localhost:3001`) shows both RP Application Sessions remain active.
   - Signing out of one RP and starting a fresh OIDC login from that RP now prompts for credentials on Central `/sign-in`.
2. **Unlinked RP Application User rejection (`CROSSAPP-07`)**: In an isolated RP database containing a pre-existing unlinked Application User with email `E`, authenticate via OIDC using a Central Identity that also has email `E` (but no Identity Link for that RP user). Confirm the RP refuses automatic email takeover and preserves the existing Application User untouched (verify in the target RP's codebase/tests; Central Identity alone cannot enforce or prove RP-side Identity Link matching).

## 7. Positive and negative scenarios

| Scenario ID | Preconditions | Action | Expected behavior | Verification method | Required evidence | Known limitations |
| --- | --- | --- | --- | --- | --- | --- |
| `CROSSAPP-01` | All 3 repos running with isolated DBs, provisioned clients, and verified test account. | Open a protected path on Book Bidding (`http://localhost:5173`), initiate sign-in, and authenticate at Central `/sign-in`. | Browser redirects through Central Identity, returns to Book Bidding callback, creates Book Bidding Application Session, and restores original requested path. | Automated browser test (`test:oidc-browser`) / Browser | Clean pre-login and post-login RP page snapshots/status notes; `test:oidc-browser` pass summary in `proof.txt`. | **BLOCKED** when Book Bidding or isolated environment is unavailable. |
| `CROSSAPP-02` | `CROSSAPP-01` active Central SSO Session + Read in Peace running (`http://localhost:3001`) with isolated DB and provisioned client. | Open Read in Peace in the same browser profile and initiate sign-in. | Central Identity reuses the existing Central SSO Session without prompting for credentials; Read in Peace creates its own independent Application Session. | Automated browser test (`test:oidc-browser`) / Browser | Clean post-login Read in Peace snapshot/status note; `test:oidc-browser` pass summary in `proof.txt`. | **BLOCKED** when Read in Peace or isolated environment is unavailable. |
| `CROSSAPP-03` | `CROSSAPP-01` and `CROSSAPP-02` active. | Inspect cookie separation and session independence across `:8080`, `:5173`, and `:3001`. | Each app uses a distinct cookie name; neither RP accepts the other RP's or Central Identity's cookie as its own Application Session. | Automated browser test (`test:oidc-browser`) | Sanitized assertion summary in `proof.txt` (cookie names only if needed; never cookie values). | **BLOCKED** without all 3 running services. |
| `CROSSAPP-04` | `CROSSAPP-01` and `CROSSAPP-02` active. | Sign out of Book Bidding; check Read in Peace and Central Identity; then sign back into Book Bidding. Repeat sign-out on Read in Peace. | Signing out of one RP leaves the other RP's Application Session and Central SSO Session active; signing back into the signed-out RP completes via Central SSO Session without re-entering credentials. | Automated browser test (`test:oidc-browser`) / Browser | Sanitized step outcomes in `proof.txt`. | **BLOCKED** without all 3 running services. |
| `CROSSAPP-05` | `CROSSAPP-01` and `CROSSAPP-02` active. | Open `http://localhost:8080/` and activate `Sign out of Central Identity`; reload both RPs; then sign out of one RP and start a new OIDC sign-in. | Central SSO Session ends (`get-session` returns `null`); both existing RP Application Sessions remain active; a new OIDC authorization prompts for credentials at `/sign-in`. | Browser (WebKit) | Clean Central signed-out snapshot + sanitized RP persistence and re-prompt notes in `proof.txt`. | **BLOCKED** without all 3 running services; not automatically asserted if `test:oidc-browser` only tests RP sign-out. |
| `CROSSAPP-06` | All 3 repos running with isolated DBs; user navigates to a deep protected path (e.g., `/auctions/...` or protected Reading route). | Initiate OIDC login from a deep protected path on Book Bidding and/or Read in Peace. | After OIDC callback and Application Session creation, browser returns to the original requested relative path (not an arbitrary external URL). | Automated browser test (`test:oidc-browser`) / Browser | Clean post-redirect path note in `proof.txt` (query-stripped). | **BLOCKED** without running RPs. |
| `CROSSAPP-07` | Isolated RP DB with an existing unlinked Application User sharing an email with a verified Central Identity. | Initiate OIDC sign-in to that RP using the Central Identity with the matching email. | RP rejects automatic email-based account linking/takeover and leaves existing Application User data intact. | RP automated test / Browser with isolated RP DB | Sanitized RP rejection assertion in `proof.txt`. | **BLOCKED** in Central-only checkout; enforcement lives in `book-bidding` and `read-in-peace` (not tested by `test:oidc-browser`). |

## 8. Required evidence

- `proof.txt` entry per scenario with Scenario ID, Feature ID (`CROSSAPP`), verification method, environment (all 3 origins + isolated DB confirmation), preconditions, expected vs. actual behavior, result state (`PASS`, `FAIL`, `BLOCKED`, `INCONCLUSIVE`, or `NOT_RUN`), sanitized evidence paths, and limitations.
- Capture screenshots/snapshots **only** on clean pre-authorization or post-callback RP pages (after redirect parameters are gone and with identities redacted).
- **Strictly excluded from all evidence**: test account credentials, client secrets, callback URLs containing `code` or `state`, authorization codes, ID/access/refresh tokens, and any session cookies (Central or RP).

## 9. Related implementation files

- [docs/local-oauth-sso.md](../../../../docs/local-oauth-sso.md) (local 3-app OIDC setup, callback table, `retarget:oauth-client` commands)
- [docs/improvement.md](../../../../docs/improvement.md) (current HTTP local SSO status, `test-oidc-browser.ts` coverage, Read in Peace PG16 volume caveat)
- [README.md](../../../../README.md) (connected projects table, OIDC sequence diagram, `bun run test:oidc-browser` invocation)
- [apps/server/src/auth.ts](../../../../apps/server/src/auth.ts) (`cookiePrefix: "central-identity"` in dev, `oauthProvider` configuration)
- [apps/web/src/portal.tsx](../../../../apps/web/src/portal.tsx) (central-only sign-out note and OIDC continuation)
- External sibling repository files (outside this checkout): `../book-bidding/scripts/test-oidc-browser.ts`, Book Bidding and Read in Peace OIDC callback handlers.

## 10. Related automated tests

- External sibling test: `../book-bidding/scripts/test-oidc-browser.ts` (`bun run test:oidc-browser` from `../book-bidding`; also invoked inside [`scripts/cutover-rehearsal.sh`](../../../../scripts/cutover-rehearsal.sh) for synthetic HTTPS cutover/rollback rehearsal).
- Central-only OIDC protocol tests in [apps/server/src/auth.test.ts](../../../../apps/server/src/auth.test.ts) cover IdP endpoints only, **not** RP Application Sessions.

## 11. Gotchas and security boundaries

- **Never claim cross-app SSO passed when only Central Identity ran**: If `book-bidding` or `read-in-peace` is not running against isolated databases, mark `CROSSAPP` scenarios `BLOCKED`.
- **Never attach RPs to their normal development DB volumes**: `docs/improvement.md` specifically notes that the local Read in Peace checkout's existing database volume contains PostgreSQL 16 data while its Compose file requests PostgreSQL 17.5 — never delete, overwrite, or attach verification runs to existing development volumes.
- **No shared reverse proxy**: Central Identity's local Caddy (`infrastructure/Caddyfile`) serves only `http://localhost:8080`. Do not proxy Book Bidding or Read in Peace through Central Identity's Caddyfile.
- **Historical verification record is not a live run**: `docs/improvement.md` records a past `test:oidc-browser` pass on `2026-11-19`; treat it as historical context only, never as a current run's `PASS` result.
- **Test-production HTTPS**: Running cross-app checks under `bun run dev:prod` (`compose.test-production.yaml`, `:8081`) requires separate test-production client IDs/secrets, isolated DBs, loopback hostname mappings (`auth-test.localhost`, `bidding-test.localhost`, `reading-test.localhost`), and browser/Node trust of Caddy's local CA.

## 12. Out-of-scope behavior

- Central-only portal sign-in, enrollment, recovery, and session checks (Level 1: `SIGNIN`, `ENROLL`, `RECOV`, `SESS`).
- Detailed server-side OIDC protocol assertions without RPs (Level 2: `OIDCAUTH`, `OIDCCLIENT`, `OIDCTOKEN`).
- External Provider (Google/GitHub) login during cross-app SSO (explicitly untested by `test:oidc-browser` and deferred for local HTTP).
- Production cutover and `sso-edge` HTTPS ingress verification (Level 4: [`PRODREADY`](./production-readiness.md)).
