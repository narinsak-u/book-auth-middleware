---
name: verify-central-identity
description: Drive Central Identity's browser portal and local OIDC service to verify sign-in, enrollment, recovery, and authorization behavior.
---

# Verify Central Identity

Use this skill to drive the real local portal and API. Read `features/README.md` first. Central Identity is the IdP; Book Bidding and Read in Peace are separate RPs.

## Launch

Requirements: Bun 1.4.2 or compatible, Docker Compose, `curl`, `jq`, and the browser tool (`browser` in Eval). No checkout of an RP is needed for portal-only checks. This isolated full Compose stack uses documented local-only defaults; it does not need `.env.keys`, decrypted env files, or production credentials.

Use a fresh shell with no app-specific Compose variables exported. Both host ports `8080` and `8025` must be free. Do not drive an existing instance or run a second verification stack; this stack uses fixed host ports. Unique Compose project name isolates containers, network, and database volume.

```sh
RUN_ID="$(date +%Y%m%d%H%M%S)-$$"
PROJECT="ci-verify-$RUN_ID"
export RUN_ID PROJECT
mkdir -p "verification-evidence/$RUN_ID"
for port in 8080 8025; do
  if ss -ltn "sport = :$port" | tail -n +2 | grep -q .; then
    echo "Port $port is occupied; stop. Do not drive that instance."
    exit 1
  fi
done
docker compose --project-name "$PROJECT" --env-file /dev/null -f compose.yaml up --build -d --wait
```

Compose starts PostgreSQL and Mailpit, applies migrations in the auth service startup command, starts API and portal, then Caddy. Wait succeeds only when configured service health checks pass. Confirm usability with the Doctor checks before browser actions. Portal: `http://localhost:8080`; Mailpit: `http://localhost:8025`.

## Doctor

Run from the repository root. Fail closed if `RUN_ID` or `PROJECT` is missing; never infer and adopt another project's instance.

```sh
test -n "$RUN_ID" && test "$PROJECT" = "ci-verify-$RUN_ID"
docker compose --project-name "$PROJECT" --env-file /dev/null -f compose.yaml ps
curl --fail --silent --show-error http://localhost:8080/health/ready
curl --fail --silent --show-error http://localhost:8080/api/auth/.well-known/openid-configuration | jq -e '.issuer == "http://localhost:8080/api/auth"'
curl --fail --silent --show-error http://localhost:8080/sign-in | grep -qi 'Central Identity'
```

All Compose services must be running. The health endpoint proves API/database readiness; discovery checks the expected issuer; the page check confirms the portal responds. If any check fails, do not drive the instance. Inspect this project's logs with `docker compose --project-name "$PROJECT" --env-file /dev/null -f compose.yaml logs --tail=100`.

## Drive

Use a fresh managed browser tab, not a borrowed user tab:

```js
const tab = await browser.open({name: `central-identity-${RUN_ID}`, app: "webkit", url: "http://localhost:8080/sign-in"});
```

Use `tab.observe()` / `tab.ariaSnapshot()` and stable labels or roles. After every action, observe the resulting state. Never set app state through page scripts or use test-only endpoints. Capture both the action and result: save the ARIA snapshot and screenshot under `verification-evidence/$RUN_ID/`, named with the feature ID and action (for example `sign-in-before.yml`, `sign-in-after.png`). Use `write()` for snapshot text and `tab.screenshot({path: ...})` for screenshots. Capture visible side effects separately: check Mailpit for sent email; use read-only app/API views for persisted state.

Only mock an external system when production code already isolates that boundary. Do not use production credentials, production endpoints, or real email providers. A local failed sign-in with a unique nonexistent account is safe and leaves no account/session data. Successful enrollment requires a valid email-verification link from the local Mailpit inbox. OIDC authorization requires an enabled client and registered callback; full RP session behavior requires the separate RP checkout and is not proven by this IdP alone.

## Evidence

Keep proof in `verification-evidence/$RUN_ID/`; cleanup must not delete it. Capture the action and resulting state, not only the final screen. For mutations, verify a second read-only view of the stored value or sent message alongside the UI. Record feature ID and exact entry path in the artifact names or a short `proof.txt`. Do not count API-only actions as proof of browser behavior. For safe dry runs, inspect actual network, files, or Git refs rather than trusting the command name.

## Cleanup

Close the managed browser tab, then remove only the named Compose project and its disposable database/service volumes:

```sh
docker compose --project-name "$PROJECT" --env-file /dev/null -f compose.yaml down --volumes --remove-orphans
```

Never use process-name kills or `docker compose down` without this exact project name. Keep `verification-evidence/$RUN_ID/`. Confirm evidence remains after teardown:

```sh
test -d "verification-evidence/$RUN_ID" && find "verification-evidence/$RUN_ID" -maxdepth 1 -type f -print
```

If launch or drive fails, run cleanup before changing the recipe or retrying. Keep the project name and run ID together; never clean up a project that this run did not create.
