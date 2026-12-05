---
name: verify-central-identity
description: Verify Central Identity across portal journeys, OIDC protocol endpoints, cross-app SSO integration, and operational readiness using leveled feature maps.
---

# Verify Central Identity

Use this skill to verify Central Identity's real local portal, OIDC protocol endpoints, operator CLIs, cross-app SSO boundaries, and operational readiness checks. Central Identity is the IdP; Book Bidding and Read in Peace are separate Relying Parties (RPs).

## Workflow and feature selection

1. **Read `features/README.md` first.** Use its four independently selectable verification levels (Level 1: Identity and Portal, Level 2: OIDC Protocol, Level 3: Cross-application Integration, Level 4: Operational Readiness) and its feature-selection guide to pick **only** the feature maps relevant to the requested scope or code change.
2. **Check prerequisites before execution.** Do not require cross-app RP infrastructure for Level 1 portal-only checks. If a required service, sibling repo, isolated database, test fixture, external provider boundary, or operator approval is unavailable, stop that path and report it explicitly as `BLOCKED` with the exact missing prerequisite.
3. **Choose the verification method appropriate to each feature.** Use managed WebKit for portal UI flows; use CLI, HTTP, automated unit/integration tests, or synthetic smoke scripts for non-browser capabilities (`OIDCCLIENT`, `OIDCTOKEN`, `PRODREADY`, and unit-tested `PROVLINK`/`INVITE`). Do not assume every feature has a browser interface.
4. **Distinguish verification scopes and tiers.** Keep portal, protocol, cross-app integration, and operational readiness checks distinct. Within operational readiness (`PRODREADY`), separate Local verification, Synthetic production-like verification (`scripts/identity-compose-smoke.sh`, `scripts/cutover-rehearsal.sh`), and Actual production verification (operator-approved only; never autonomous).
5. **Avoid duplicate checks.** Cross-reference shared scenarios across feature maps (such as `SIGNIN-01` and `SESS-01`, or `RECOV-03` and `SESS-06`) rather than repeating identical runs.
6. **Preserve environment isolation and safety.** Run Launch, Doctor, Drive/CLI/HTTP checks, Evidence capture, and Cleanup below for disposable local verification. Never load `.env` files, production settings, or production credentials into local verification runs; never send real emails or automate real personal external-provider accounts.

## Launch

Requirements: Bun 1.4.2 or compatible, Docker Compose, `curl`, `jq`, `ss`, and Eval's `browser` tool. Run portal checks from the repository root. Use only the local Compose defaults. Do not load `.env` files, production settings, or production credentials.

Use one Bash shell for Launch, Doctor, and Cleanup. The shell environment must not reach Compose. The Docker wrapper below passes only `PATH`, `HOME`, and `DOCKER_CONFIG` to the Docker CLI. It drops `DOCKER_HOST`, `DOCKER_CONTEXT`, proxy variables, and application variables. The selected Docker context must use a local Unix socket.

The stack binds `127.0.0.1:8080` and `127.0.0.1:8025`. Do not drive an existing instance or start a second stack. A unique Compose project owns its containers, network, and named volumes. The root `.gitignore` already ignores `/verification-evidence/`.

```bash
set -euo pipefail
umask 077
RUN_ID="$(date +%Y%m%d%H%M%S)-$$-$RANDOM"
PROJECT="ci-verify-$RUN_ID"
EVIDENCE_DIR="verification-evidence/$RUN_ID"
export RUN_ID PROJECT
docker_config="${DOCKER_CONFIG:-$HOME/.docker}"
LOCAL_DOCKER=false
docker_clean() {
  env -i "PATH=$PATH" "HOME=$HOME" "DOCKER_CONFIG=$docker_config" docker "$@"
}
compose() {
  docker_clean compose --project-name "$PROJECT" --env-file /dev/null -f compose.yaml "$@"
}
cleanup_failed_launch() {
  local result=$?
  trap - EXIT
  if [[ "$LOCAL_DOCKER" == true ]]; then
    compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  fi
  if [[ -f verification-evidence/.active-run/run-id ]] &&
     [[ "$(cat verification-evidence/.active-run/run-id)" == "$RUN_ID" ]]; then
    rm verification-evidence/.active-run/run-id
    rmdir verification-evidence/.active-run
  elif [[ -d verification-evidence/.active-run ]] &&
       [[ -z "$(find verification-evidence/.active-run -mindepth 1 -maxdepth 1 -print -quit)" ]]; then
    rmdir verification-evidence/.active-run
  fi
  rmdir "$EVIDENCE_DIR" 2>/dev/null || true
  exit "$result"
}
wait_for_service() {
  local service="$1" attempts="$2" require_health="$3" id state health
  for ((attempt=0; attempt<attempts; attempt++)); do
    id="$(compose ps -q "$service")"
    if [[ -n "$id" ]]; then
      state="$(docker_clean inspect -f '{{.State.Status}}' "$id")"
      if [[ "$state" != running ]]; then
        compose logs --tail=80 "$service" >&2
        return 1
      fi
      health="$(docker_clean inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")"
      if [[ "$require_health" == true && "$health" == healthy ]]; then return 0; fi
      if [[ "$require_health" == false && ( "$health" == healthy || "$health" == none ) ]]; then return 0; fi
    fi
    sleep 2
  done
  compose logs --tail=80 "$service" >&2
  return 1
}

if [[ -e verification-evidence/.active-run ]]; then
  echo "An earlier verification run holds the marker. Doctor or clean up that exact run first." >&2
  exit 1
fi
mkdir verification-evidence/.active-run
trap cleanup_failed_launch EXIT
printf '%s\n' "$RUN_ID" > verification-evidence/.active-run/run-id

context="$(docker_clean context show)"
endpoint="$(docker_clean context inspect "$context" --format '{{(index .Endpoints "docker").Host}}')"
case "$endpoint" in
  unix://*) ;;
  *) echo "Refusing a non-local Docker endpoint." >&2; exit 1 ;;
esac

mkdir -p "$EVIDENCE_DIR"
for port in 8080 8025; do
  if ss -ltn "sport = :$port" | tail -n +2 | grep -q .; then
    echo "Port $port is occupied. Stop; do not drive that instance." >&2
    exit 1
  fi
done
if [[ -n "$(docker_clean ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]] ||
   [[ -n "$(docker_clean volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ]]; then
  echo "The unique Compose project already has resources. Stop without reusing them." >&2
  exit 1
fi
LOCAL_DOCKER=false

LOCAL_DOCKER=true
compose up --detach db mailpit
wait_for_service db 60 true
wait_for_service mailpit 30 false
compose up --detach --no-deps auth
wait_for_service auth 180 true
compose up --detach --no-deps web
wait_for_service web 90 true
compose up --detach --no-deps caddy
wait_for_service caddy 30 false

ready=false
for ((attempt=0; attempt<60; attempt++)); do
  if curl --fail --silent http://localhost:8080/health/ready >/dev/null &&
     curl --fail --silent http://localhost:8080/sign-in >/dev/null; then
    ready=true
    break
  fi
  sleep 2
done
[[ "$ready" == true ]]
printf 'RUN_ID=%s\nPROJECT=%s\n' "$RUN_ID" "$PROJECT"
trap - EXIT
```

This starts PostgreSQL and Mailpit first, then the auth service and its migrations, the portal, and Caddy. It waits for each service before starting its dependent service. The auth service gets up to six minutes to install dependencies and become healthy. Its Docker healthcheck can report `unhealthy` while installation continues; this loop waits for recovery or timeout. Do not paste raw container logs into evidence or reports.

Keep this Bash shell open. Eval has a separate runtime. It reads the run ID from `verification-evidence/.active-run/run-id`.

## Doctor

Run Doctor before the first browser action and after any failed drive. Use the same Bash shell and the `docker_clean` and `compose` functions from Launch. The checks fail closed if the run marker, project identity, service set, health, port ownership, issuer, or portal page is wrong.

```bash
set -euo pipefail
: "${RUN_ID:?Run Launch in this shell first}"
: "${PROJECT:?Run Launch in this shell first}"
[[ "$RUN_ID" =~ ^[0-9]{14}-[0-9]+-[0-9]+$ ]]
[[ "$PROJECT" == "ci-verify-$RUN_ID" ]]
[[ "$(cat verification-evidence/.active-run/run-id)" == "$RUN_ID" ]]

context="$(docker_clean context show)"
endpoint="$(docker_clean context inspect "$context" --format '{{(index .Endpoints "docker").Host}}')"
case "$endpoint" in
  unix://*) ;;
  *) echo "Refusing a non-local Docker endpoint." >&2; exit 1 ;;
esac

actual_services="$(docker_clean ps \
  --filter "label=com.docker.compose.project=$PROJECT" \
  --format '{{.Label "com.docker.compose.service"}}' | sort)"
expected_services=$'auth\ncaddy\ndb\nmailpit\nweb'
[[ "$actual_services" == "$expected_services" ]]

for service in db auth web mailpit caddy; do
  id="$(compose ps -q "$service")"
  [[ -n "$id" ]]
  [[ "$(docker_clean inspect -f '{{.State.Status}}' "$id")" == running ]]
  health="$(docker_clean inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id")"
  if [[ "$service" == db || "$service" == auth || "$service" == web ]]; then
    [[ "$health" == healthy ]]
  else
    [[ "$health" == healthy || "$health" == none ]]
  fi
done

docker_clean port "$(compose ps -q caddy)" 8080/tcp | grep -Fx '127.0.0.1:8080' >/dev/null
docker_clean port "$(compose ps -q mailpit)" 8025/tcp | grep -Fx '127.0.0.1:8025' >/dev/null
curl --fail --silent --show-error http://localhost:8080/health/ready
curl --fail --silent --show-error http://localhost:8080/api/auth/.well-known/openid-configuration |
  jq -e '.issuer == "http://localhost:8080/api/auth"' >/dev/null
curl --fail --silent --show-error http://localhost:8080/sign-in | grep -qi 'Central Identity'
echo "Doctor passed for $PROJECT"
```

If any check fails, do not drive the page. Inspect only this project's logs locally. Do not save or share raw logs, request bodies, query strings, cookies, or tokens. Clean up before retrying.

## Drive

Use a fresh managed WebKit tab. Do not borrow a user tab. On OMP 19.4.3 with Eval Bun 1.4.5, `browser.open({app:"webkit"})`, `observe()`, `ariaSnapshot()`, `text()`, `fill()`, `click()`, `goto()`, `waitFor*()`, element `attr()`, `requests()`, `write()`, `browser.close()`, and `screenshot({path})` worked against this portal. The screenshot call saved files even though the browser help summary omits `path`. `browser.targets({app:"webkit"})` is unsupported; this skill opens managed tabs and does not need target adoption. Managed Chromium failed on this host because `libnspr4.so` is missing. Keep this skill and the feature index on WebKit. Do not add Playwright or another browser tool.

```js
globalThis.verifyRunId = (await read("verification-evidence/.active-run/run-id")).trim();
globalThis.verifyEvidenceDir = `verification-evidence/${verifyRunId}`;
globalThis.centralIdentityTab = await browser.open({
  name: `central-identity-${verifyRunId}`,
  app: "webkit",
  url: "http://localhost:8080/sign-in"
});
```

Use accessible labels and roles for Portal controls. Do not inspect or return field values, form contents, page HTML, or response bodies after entering credentials or profile data. Wait for safe status text and record only booleans or status codes. Save empty-form screenshots before entering values. Capture results only on clean regions that contain no identity or secret. Do not capture any Mailpit UI, message rows, details, verification/reset links, authorization callbacks, or page whose URL path, query, or fragment may contain a token or session value.
Save snapshots and screenshots under `verifyEvidenceDir` only after removing sensitive state from the page. Redact test identities and all token-like path segments, query values, and fragments before writing. If inspecting `centralIdentityTab.requests()`, record only method, status, and a sanitized path; remove the query and replace token-like path segments with `[redacted]`. Never save request headers, bodies, cookies, request IDs, full metadata, or values from `request(id)`.
Do not inspect Mailpit with `observe()`, `ariaSnapshot()`, `text()`, `extract()`, `form()`, or screenshots; accessible names can contain a recipient or one-time link. With `VERIFY_EMAIL` holding only the current run's synthetic address, query the local Mailpit search API and reduce the response to a boolean before output. For example, use `curl --fail --silent --get --data-urlencode "query=to:${VERIFY_EMAIL}" http://localhost:8025/api/v1/search 2>/dev/null | jq -e '.messages_count > 0' >/dev/null 2>&1`; print only a generic present/absent status. Never print the query, message ID, subject, recipient, body, or response JSON.
If a verification link is required to continue an enrollment or recovery flow, retrieve its message and extract the link only in transient memory, then navigate to it inside the same Eval operation. Never return, print, log, or save the message, link, token, or URL. Do not inspect or capture the token-bearing page URL in its path, query, or fragment. Use known form labels, wait for a safe result status, navigate to a clean URL, then capture identity-free evidence. Keep raw message data and links in local variables only and discard them immediately.
Use only unique `@example.test` identities and local Mailpit. Do not use production credentials, production endpoints, real email providers, or third-party provider accounts. A failed sign-in for a nonexistent identity is safe. Successful enrollment and recovery must use messages delivered to this run's local Mailpit inbox. OIDC authorization requires both RPs, isolated databases, and locally provisioned clients. Never start an RP against its normal development database volume.

## Evidence

Keep proof in `verification-evidence/$RUN_ID/`. The root `.gitignore` already excludes that directory. Capture the user action and the resulting state, not just the final page. For mutations, verify the side effect through a second read-only view.

Use these runtime verification result states:

- `PASS`: Expected behavior was demonstrated at runtime.
- `FAIL`: Actual behavior contradicted expected behavior.
- `BLOCKED`: Required infrastructure, credentials, fixture, or operator approval was unavailable.
- `INCONCLUSIVE`: Execution occurred, but evidence was insufficient.
- `NOT_RUN`: Scenario was not executed.

Report source-code inspection and automated unit/integration test coverage **separately** from runtime verification results; never fabricate runtime results from source inspection.

Record each verified or attempted scenario in `verification-evidence/$RUN_ID/proof.txt` and the final report with:

- Scenario ID and Feature ID
- Verification method and Environment
- Preconditions
- Expected behavior and Actual behavior
- Result (`PASS`, `FAIL`, `BLOCKED`, `INCONCLUSIVE`, or `NOT_RUN`)
- Sanitized evidence paths
- Limitations

Never record raw passwords, client secrets, authorization codes, access tokens, refresh tokens, ID tokens, session cookies, email verification tokens, password reset tokens, invitation tokens, test identities, message IDs, subjects, message bodies, sensitive URL query parameters (`token=`, `code=`, `state=`, `sig=`, `oauth_query=`, `invitation=`), or token-bearing URL fragments in screenshots, snapshots, network notes, `proof.txt`, or reports. Use redacted artifacts and boolean/status assertion results instead.

For sign-in or reset success, capture a page region that shows the result but omits the account identity. For Mailpit, record only that the expected message appeared. Do not capture the message row or body. For OIDC, capture only a page before authorization or after the RP has returned to a clean page. Never capture a callback URL or authorization result while it contains a code or state. For operator client provisioning (`OIDCCLIENT`), suppress or discard one-time `clientSecret` stdout and never save it.

## Cleanup

Close only the managed tab opened by this run. Use the same Bash shell and Docker wrappers. Confirm the marker still names this run, then remove only its Compose project and disposable volumes:

In Eval, close the managed tab and clear in-memory test values and sensitive link/session data:

```js
await browser.close({name: `central-identity-${verifyRunId}`});
for (const key of [
  "centralIdentityTab", "verificationHref", "verificationUrlObject",
  "resetHref", "resetUrlObject", "resetHrefInfo",
  "activeSessionBody", "activeSessionJson",
  "recoverySessionBody", "recoverySessionJson",
  "signInSuccessAfter", "recoverySignedInSnapshot", "mailMessageSnapshot",
  "verifyTestEmail", "verifyTestUsername", "verifyTestName",
  "verifyTestPassword", "verifyNewPassword",
  "finalSessionBody", "signedOutSessionBody", "resetInboxBody"
]) delete globalThis[key];
```

```bash
set -euo pipefail
[[ "$RUN_ID" =~ ^[0-9]{14}-[0-9]+-[0-9]+$ ]]
[[ "$PROJECT" == "ci-verify-$RUN_ID" ]]
[[ "$(cat verification-evidence/.active-run/run-id)" == "$RUN_ID" ]]
context="$(docker_clean context show)"
endpoint="$(docker_clean context inspect "$context" --format '{{(index .Endpoints "docker").Host}}')"
case "$endpoint" in
  unix://*) ;;
  *) echo "Refusing a non-local Docker endpoint." >&2; exit 1 ;;
esac
compose down --volumes --remove-orphans
rm verification-evidence/.active-run/run-id
rmdir verification-evidence/.active-run
test -d "verification-evidence/$RUN_ID"
find "verification-evidence/$RUN_ID" -maxdepth 1 -type f -printf '%f\n'
```

Do not use process-name kills, `docker volume rm`, or Compose commands without this exact project name. Never delete the evidence directory. If the shell was interrupted, do not launch another run while `.active-run` exists. Verify the marker's exact project containers before running Doctor or Cleanup for that run.

If launch or a drive fails, clean up that run before changing the recipe or retrying. A failed drive also requires Doctor before another browser action. Keep evidence from completed actions through every cleanup.
