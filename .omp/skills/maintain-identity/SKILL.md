---
name: maintain-identity
description: Maintain Central Identity verification maps with incremental source review, safe targeted checks, evidence validation, independent review, and approval-gated local edits.
disable-model-invocation: true
---

# Maintain Central Identity

Maintain the Central Identity verification skill without repeating the full repository audit when a trustworthy baseline identifies a smaller scope. This skill is user-invoked and does not edit skill files before approval. It may append sanitized, append-only TSV audit-log rows before approval to preserve an accurate decision trail.

## Modes

Accept a maintenance mode and optionally add `audit-only` to `/skill:maintain-identity`:

- `incremental`: default. Inspect changes since the last trustworthy source baseline and select affected features.
- `full`: inspect all feature maps and supported verification surfaces.
- `targeted`: inspect only named feature IDs or scenario IDs and their declared dependencies.
- `audit-only`: modifier for any mode. Inspect, verify, review, and propose changes, but never edit skill files.

Examples:

- `/skill:maintain-identity incremental`
- `/skill:maintain-identity full audit-only`
- `/skill:maintain-identity targeted PROFILE PROFILE-06 audit-only`

Read [`../verify-central-identity/features/README.md`](../verify-central-identity/features/README.md) first. Use its feature registry and selection guide. Read [`../verify-central-identity/SKILL.md`](../verify-central-identity/SKILL.md) for launch, Doctor, browser, evidence, and cleanup procedures. Do not copy those procedures here.

Use one primary orchestrator. Read one affected map directly when the scope is small. Delegate read-only source review only when multiple independent maps need substantial investigation. Children do not drive applications or edit files. Do not start a review panel for routine map changes.

## 1. Discover changes

Inspect `git status --short`, the current `HEAD`, and changed paths before exploring source. Include tracked, untracked, staged, and unstaged paths. Do not read or alter unrelated user changes.

Find the latest structurally valid, completed `phase=baseline` row in `.audit/verify-central-identity.tsv`. A usable row's `decision` must contain `source HEAD=<40-character commit SHA>` and `features=<comma-separated feature IDs>`, its evidence must be `git://commit/<same SHA>`, and its `result` must exactly equal `source reviewed; runtime results remain scenario-specific`. Ignore malformed or incomplete rows as non-baselines.
Scan every later TSV row, regardless of phase, for an explicit correction that names the candidate row number or full SHA as superseded, invalid, or based on incomplete review. A bare mention does not invalidate a candidate. Ignore a candidate invalidated by a later correction. Use `phase=baseline-correction` for new baseline corrections, but do not require that phase when recognizing older rows. If a correction may apply but cannot be matched confidently, treat the baseline as unavailable and use full mode. A valid baseline is source review only, never a runtime result.

For incremental mode, compare that commit with `HEAD` and include current working-tree paths. Map changed paths to feature maps through their related-implementation sections and the feature-selection guide. Include every map that cites a changed shared source file. If a path has no reliable feature mapping, include the corresponding broad feature set or switch to full mode.
For tracked files with staged or unstaged changes, inspect the committed snapshot separately with `git show HEAD:<path>` as well as the staged and working-tree versions. A local override must not hide committed content from source review. Do not advance the baseline until every committed source version through the recorded `HEAD` has been inspected; if it cannot be inspected, defer baseline advancement.

Use full mode when the baseline row is missing, malformed, unreachable, or predates an index change. Also use full mode when changed paths cannot be mapped reliably.

Targeted mode does not need a baseline. Reject unknown feature or scenario IDs before running checks. Include shared scenarios and dependencies named by the selected maps, but do not repeat identical assertions.

## 2. Plan the selected work

Classify each finding as source drift, missing coverage, documentation defect, verification-infrastructure defect, or product defect. Cite the source path and lines for source claims.

Select only affected scenarios. Record the required method and prerequisites for each before execution. Distinguish source inspection, automated tests, runtime verification, and partial evidence. Do not start Docker, browsers, sibling applications, or external providers until a selected scenario requires them.

For full mode, reuse the source, live-verification, and cleanup invariants in `skill://maintain-verification-skill`. That skill's PR requirement is deferred unless the user explicitly requests a PR. A local documentation change can finish while unrelated scenarios remain blocked.

## 3. Verify selected scenarios

Use [`../verify-central-identity/SKILL.md`](../verify-central-identity/SKILL.md) as the authority for safe execution. Use only disposable local environments, synthetic identities, local Mailpit, and approved local test clients. Never load production credentials, use a normal Relying Party database, send real email, or automate personal external-provider accounts.

Before browser or protocol checks, verify prerequisites and pass Doctor for the exact disposable run. If Doctor fails, do not drive the application. After a failed drive, run Doctor again before another action. If the UI is wedged while services remain healthy, return it to a known state or relaunch; do not guess.

Run positive and negative checks where they apply to the changed behavior. Do not modify product code to make a verification pass. If a prerequisite is unavailable, mark only that scenario `BLOCKED` or `NOT_RUN` and continue unrelated documentation work.

Record each attempted scenario in the run's `proof.txt` with Scenario ID, Feature ID, Verification method, Environment, Preconditions, Expected behavior, Actual behavior, Result, Sanitized evidence paths, and Limitations. Use the exact method prefix `Runtime:`, `Automated test:`, or `Source inspection`; use one exact uppercase Result state from `PASS`, `FAIL`, `BLOCKED`, `INCONCLUSIVE`, or `NOT_RUN` without trailing commentary.
Each evidence line must contain exactly one plain repository-relative path, with no list marker, `.` path segment, doubled separator, Markdown link, code ticks, line-range suffix, trailing separator, or trailing punctuation. Use exact lowercase `none` as the sole entry when no evidence exists. Blank evidence fields, `n/a`, `not applicable`, and `none` mixed with paths are invalid.
Runtime and automated-test `PASS` or `FAIL` results require a separate sanitized artifact inside the current run; `proof.txt` is the record, not its own evidence. Preserve map-required status and boolean assertions in `proof.txt`, and add a compact safe artifact for the auditor. If no safe artifact can be produced, mark the scenario `INCONCLUSIVE`, `BLOCKED`, or `NOT_RUN` as appropriate. Report source-inspection findings separately and do not encode them as a proof `PASS`.

Clean up only resources proven to belong to the current run. Preserve its evidence directory. Verify cleanup and evidence preservation after the last drive.

The referenced cleanup snippet prints evidence basenames. Keep its run-ownership checks, but suppress that listing and report only a count or the auditor's sanitized output. Never print artifact basenames.

## 4. Audit evidence

After cleanup, run:

```sh
bun .omp/skills/maintain-identity/scripts/audit-evidence.ts --run-id "$RUN_ID"
```

If no disposable run was started because selected work was source/test-only or setup was blocked before a run ID existed, mark the evidence audit `NOT_RUN` in the report and skip the utility. Never invent or reuse an earlier run ID. If a run started, audit its evidence after cleanup.

The utility validates proof structure, feature and scenario references, result states, evidence paths, run-directory containment, and supported text evidence for likely sensitive values. Every non-`none` evidence reference, regardless of method or result state, must resolve exactly to a regular, single-linked file inside the current run directory; list markers, `.` path segments, doubled or trailing separators, formatting wrappers, and line-range suffixes are not accepted. Recognized proof fields before the first `Scenario ID` are errors.
The scanner reads only valid UTF-8 supported text. Oversized, invalid-UTF-8, or NUL-containing non-proof artifacts are skipped and add a warning; `proof.txt` with any of these conditions adds an error. CSV and TSV artifacts are not parsed or read; they add a human-review warning and cannot support `PASS`. Unscanned text cannot support `PASS`; warnings produce `INCONCLUSIVE` unless another error makes the audit `FAIL`.

Plain-text and Markdown assignment labels include emphasis and inline-code combinations, blockquote (`>`) and pipe-table (`|`) delimiters, fields inside `(...)` or `[...]`, CR-only line endings, and multiple sensitive assignments on one line. Only plain-text colon labels at equal or lesser indentation end a sensitive field continuation; deeper-indented lines remain in that value. Markdown is scanned line by line; each pipe-bearing line adds one human-review warning, and each sensitive-field label adds a separate warning with the 1-based column of its key. Pipe-bearing lines are never skipped. URL queries and reset paths are scanned independently within each pipe-delimited cell. Inline-code spans do not provide URL-wrapper exemptions and do not pair across blank lines. Fenced blocks, four-space/tab-indented lines, and lines crossed by multiline inline-code spans also receive no wrapper exemptions; sensitive content remains scanned. Fence tracking stays inside the opening list and blockquote containers. A closing `)` or `>` exempts a redaction marker only when it closes an unescaped Markdown HTTP(S) link with a non-empty label or an HTTP(S) autolink outside an HTML tag, attribute, or comment; link destinations cannot contain whitespace, and balanced path parentheses are supported. Text after a valid closing wrapper is outside its destination. Adjacent URLs are scanned independently. Bare URL punctuation and malformed wrappers do not count as redaction markers. The scanner does not infer table header/value associations or associate later unlabeled lines with a Markdown field. Every Markdown sensitive-field label adds a warning even when its same-line value is a redaction marker; empty same-line fields are ambiguous. These warnings, plus CSV/TSV fallback warnings, prevent ambiguous evidence from supporting `PASS`. Same-line Markdown field values and common credential patterns remain scanned. This does not certify unlabeled text near a same-line marker as unrelated content; review surrounding text manually. It recognizes `central-identity.session_token` and `better-auth.session_token` as sensitive fields and JSON keys.
For JSON, it parses decoded keys and scans decoded strings recursively, including property names and strings under ordinary keys. Sensitive-key context follows nested objects and arrays; numeric and boolean scalars under sensitive keys are candidates. Any string `name`/`value` record is a candidate unless its value is exactly redacted, which can flag unrelated records for human review. A duplicate decoded property name within one object adds a warning and prevents `PASS`; if another error exists, the overall audit is `FAIL`.
It decodes sensitive query names and values in query strings, fragment parameters, and hash-routed query strings, including access and refresh tokens. HTML-escaped query separators such as `&amp;`, `&#38;`, and `&#x26;` are normalized before scanning. Each literal `?` is treated as a possible query start and excluded from both parameter names and values. In Markdown, query and reset-path matching scans non-overlapping spans split at recognized URL wrappers, so adjacent links do not rescan one another. A whitespace-invalid destination is abandoned so a later valid link can be recognized. A nested link candidate inside an active destination is not promoted to a separate wrapper; only the balanced outer destination creates a closer. The scanner also detects reset paths after a slash, quote, whitespace, or label.
A marker is exempt only when it is the complete field, unquoted decoded query, or path-token value. Quoted field markers need a matching pair and no suffix. `Authorization` may include a `Basic` or `Bearer` scheme followed by one exact marker. A quoted URL marker requires a literal closing quote paired with an opening quote immediately before an HTTP(S) URL and outside any preceding unquoted URL token; a nearby quote inside the URL or closing prose does not count. Percent-encoded quotes do not delimit a wrapper. Only literal wrapper punctuation may follow the closing quote within the captured URL value; adjacent prose and quoted URLs are checked independently. Unparseable JSON produces a warning and receives the text scan; it cannot establish clean evidence.
The utility rejects symlinked run directories, proof files, and evidence references, plus multiply linked evidence files. On Linux with `/proc/self/fd`, it pins the repository and run directories while walking them, reads proof and evidence through descriptors under that pinned run, and validates references against the files discovered in that pass. It rechecks directory entries and file identity, size, link count, and timestamps before returning. A detected tree change adds a warning; the result is `INCONCLUSIVE` unless another error makes it `FAIL`. A proof file that changes while being read adds an error and yields `FAIL`. Names containing U+FFFD are not opened because decoded directory entries may collide; this adds a warning and prevents `PASS` unless another error makes it `FAIL`.
The evidence tree must remain quiescent during the audit, which runs after cleanup; concurrent writers are not synchronized. Supported text reads are capped at `MAX_TEXT_BYTES + 1`. If directory pinning is unavailable, the audit is `INCONCLUSIVE` unless another error makes it `FAIL`. It prints finding codes and sanitized file locations only, never matching content.

The audit checks structure and file existence, not behavior. File existence or path placement does not prove an artifact was created during this run or that its contents support the expected result. The utility does not inspect Mailpit, read image contents, or OCR screenshots. Do not inspect Mailpit with browser accessible-name, text, body, or screenshot APIs. For evidence capture, record only a message-presence boolean. To continue enrollment or recovery, follow the existing no-output procedure: retrieve/extract a required local verification link only in transient memory, navigate within the same Eval operation, and never return, print, log, save, or screenshot the message, recipient, link, URL, or token. If tool output cannot be kept free of those values, mark the scenario `INCONCLUSIVE` and stop. Report unscanned images as requiring human review; never claim the evidence scan cleared them.

A missing file, invalid path, duplicate or unknown scenario ID, duplicate field, invalid status, or missing runtime evidence blocks evidence validation. Do not promote that scenario to `PASS`. A sensitive-content finding is a security issue. Do not repeat the matched value. Preserve safe evidence and require human review when the finding is security-critical.

## 5. Review and propose changes

Append decision points and verification outcomes to the canonical TSV using [`../show-me-your-work/SKILL.md`](../show-me-your-work/SKILL.md). Sanitized TSV entries are exempt from skill-file approval because they are append-only audit records. Never put passwords, identities, message content, links, tokens, or raw response bodies in the log.

Prefer one independent reviewer from a different vendor when one is configured. If none is available, use one independent same-vendor reviewer and label it as additional review, not cross-vendor review. Do not add paid providers for workflow mechanics. Give reviewers sanitized evidence through a supported shared mechanism. If they cannot access or verify evidence, report that limitation. Require explicit human review before clearing a security-critical finding when independent review is incomplete.

Prepare a concise proposal with proven source drift, missing feature coverage, incorrect references, verification-procedure defects, evidence-handling changes, review findings, and unresolved product or infrastructure issues. Name each intended file and the proposed change. Ask for explicit approval before editing skill files. `audit-only` always stops at the proposal.

## 6. Apply approved changes

After approval, edit only the explicitly authorized local skill files. Preserve valid procedures and keep every capability grounded in current source. Do not edit application behavior, database schemas, deployment configuration, or unrelated skills.

Validate feature-index links, source references, and scenario ID uniqueness after the last edit. Run targeted verification only when safe prerequisites exist and a scenario needs it. Inspect the final diff. Do not commit, push, or open a PR automatically. If the user explicitly defers a built-in PR requirement, record that decision in the TSV and stop at local completion.

Append a new `phase=baseline` row only after source review has covered every change through the recorded `HEAD` and every changed path maps to reviewed features. Use this shape:

- `decision`: `source HEAD=<full commit SHA>; features=<comma-separated feature IDs>`
- `evidence`: `git://commit/<full commit SHA>`
- `result`: `source reviewed; runtime results remain scenario-specific`

Advance the source baseline even when a runtime scenario is blocked, but only after all source changes through that commit were reviewed. Never treat baseline advancement as product verification completion.

## Report

Use separate completion states:

- **Skill maintenance**: `clean`, `changed`, or `blocked`.
- **Product verification**: source inspection, automated tests, and runtime scenarios reported separately, with a result for each attempted scenario.
- **Independent review**: cross-vendor, same-vendor additional review, or blocked, with evidence-access limits.

Include changed files, resolved drift, added or updated coverage, evidence-audit results, cleanup status, remaining blockers, and recommended follow-up. State `NOT_RUN`, `BLOCKED`, or `INCONCLUSIVE` where appropriate. Never claim incomplete product verification passed.

For non-audit-only runs, advance the baseline after the complete source review even when the result is clean and no skill file needs changing. This is a source-review checkpoint, not a product-verification result. Do not advance it in audit-only mode or while any change through the recorded `HEAD` remains unreviewed.