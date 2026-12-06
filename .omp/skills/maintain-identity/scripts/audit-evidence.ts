import { constants as fsConstants } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const RESULT_STATES = ["PASS", "FAIL", "BLOCKED", "INCONCLUSIVE", "NOT_RUN"] as const;
type FieldName =
  | "Scenario ID"
  | "Feature ID"
  | "Verification method"
  | "Environment"
  | "Preconditions"
  | "Expected behavior"
  | "Actual behavior"
  | "Result"
  | "Sanitized evidence paths"
  | "Limitations";
type Scenario = {
  line: number;
  fields: Map<FieldName, string>;
  duplicateFields: FieldName[];
  evidenceLines: { text: string; line: number }[];
};
type ParsedProof = { scenarios: Scenario[]; preambleLines: number[] };
type FileSnapshot = Pick<
  Awaited<ReturnType<typeof lstat>>,
  "dev" | "ino" | "size" | "mtimeMs" | "ctimeMs" | "nlink"
>;
type SafeTextRead = {
  text: string | null;
  hardLinked: boolean;
  regular: boolean;
  snapshot: FileSnapshot | null;
};
type PinnedEvidenceScan = {
  pinned: boolean;
  proofText: string | null;
  files: Map<string, FileSnapshot>;
};
type OpenFileHandle = Awaited<ReturnType<typeof open>>;
type DirectorySnapshot = {
  handle: OpenFileHandle;
  parent: OpenFileHandle;
  name: string;
  dev: number;
  ino: number;
  entries: string[] | null;
};
type EvidenceExtraction = {
  paths: { raw: string; line: number }[];
  invalidLines: number[];
  traversalLines: number[];
};
type Finding = {
  code: string;
  severity: "error" | "warning";
  file?: string;
  line?: number;
  column?: number;
};
type MarkdownWarning =
  | { code: "markdown-pipe-content-needs-human-review"; line: number }
  | { code: "markdown-sensitive-field-needs-human-review"; line: number; column: number };
type AuditResult = {
  audit: "PASS" | "FAIL" | "INCONCLUSIVE";
  runId: string;
  counts: {
    featureMaps: number;
    scenarios: number;
    proofEntries: number;
    evidenceFiles: number;
    textFilesScanned: number;
  };
  findings: Finding[];
};
type Options = { root: string; runId: string };

const FIELD_NAMES: FieldName[] = [
  "Scenario ID",
  "Feature ID",
  "Verification method",
  "Environment",
  "Preconditions",
  "Expected behavior",
  "Actual behavior",
  "Result",
  "Sanitized evidence paths",
  "Limitations",
];
const REQUIRED_FIELDS = FIELD_NAMES;
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".json", ".log"]);
const HUMAN_REVIEW_TEXT_EXTENSIONS = new Set([".csv", ".tsv"]);
const MAX_TEXT_BYTES = 1024 * 1024;
const SENSITIVE_KEYS = String.raw`(?:central-identity[.]session[_-]?token|better-auth[.]session[_-]?token|x[_-]?enrollment[_-]?invitation|password|passphrase|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|id[_-]?token|token|state|sig|oauth[_-]?query|invitation|cookie|set[_-]?cookie|authorization|code|session[_-]?(?:cookie|token)|code[_-]?verifier|authorization[_-]?code|(?:password[_-]?reset|email[_-]?verification|invitation|reset|verification)[_-]?token)`;
const SENSITIVE_JSON_KEYS = new RegExp(String.raw`^(?:${SENSITIVE_KEYS})$`, "i");
const REDACTED_VALUES = new Set(["<redacted>", "[redacted]", "redacted"]);
const MAX_ENCODED_REDACTED_MARKER_LENGTH = Math.max(
  ...[...REDACTED_VALUES].map((value) => value.length * 3),
);
const SENSITIVE_TEXT_FIELD_PATTERN = new RegExp(
  String.raw`(?:^|(?<=[,\s;{}>|(\[]))[\`_*]{0,8}["']?(${SENSITIVE_KEYS})["']?[\`_*]{0,8}[:=]`,
  "gi",
);
const MARKDOWN_URL_PATTERN = /^https?:\/\/[^/?#<>\s]+(?:[/?#][^<>\s]*)?$/i;
const HTML_PARAMETER_SEPARATOR_PATTERN = /&(?:amp|#0*38|#x0*26);/gi;
const FIELD_LABEL_PATTERN = /^\s*[A-Za-z][A-Za-z0-9 _-]*:(?!\/\/)\s*/;
const CREDENTIAL_SCHEME_PATTERN = /["']?\b(?:Basic|Bearer)\s+/gi;
const SENSITIVE_URL_PARAMETER_PATTERNS = [
  /[?&]([^?=&#\s]+)=([^?&#\s]*)/gi,
  /#([^?&#=\s]+)=([^?&#\s]*)/gi,
];
const RESET_LINK_PATTERN = /(?:https?:\/\/[^\s/?#"'<>]+)?(?:^|[\/"' \t:=])(?:reset-password|password-reset|verify-email(?:-address)?|email-verification|confirm-email|invitation|invite)\/([^/?#\s]+)/gi;
const SENSITIVE_CONTENT_PATTERNS = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
];
const EVIDENCE_PATH_PATTERN = /^(?:verification-evidence|apps|packages|scripts|docs|\.audit|\.omp)\/[A-Za-z0-9_./:-]+$/;
function emit(result: AuditResult, exitCode: number): void {
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = exitCode;
}
function parseOptions(args: string[]): Options | "help" | null {
  let root = process.cwd();
  let runId = "";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help") return "help";
    if ((arg === "--run-id" || arg === "--root") && index + 1 < args.length) {
      const value = args[index + 1];
      if (arg === "--run-id") runId = value;
      else root = value;
      index += 1;
      continue;
    }
    return null;
  }
  if (!/^\d{14}-\d+-\d+$/.test(runId)) return null;
  return { root, runId };
}

function isWithin(root: string, target: string): boolean {
  const relativePath = relative(root, target);
  return relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));
}

function safePathLabel(root: string, target: string): string {
  const value = relative(root, target).split(sep).join("/");
  if (value.startsWith("verification-evidence/")) {
    return "verification-evidence/[run]/[artifact]";
  }
  if (value.startsWith(".omp/skills/verify-central-identity/features/")) {
    return "feature-map/[map]";
  }
  return "[redacted-path]";
}

function makeResult(runId: string): AuditResult {
  return {
    audit: "PASS",
    runId,
    counts: { featureMaps: 0, scenarios: 0, proofEntries: 0, evidenceFiles: 0, textFilesScanned: 0 },
    findings: [],
  };
}

function addFinding(
  result: AuditResult,
  code: string,
  severity: Finding["severity"],
  root?: string,
  file?: string,
  line?: number,
  column?: number,
): void {
  const finding: Finding = { code, severity };
  if (file && root) finding.file = safePathLabel(root, file);
  if (line !== undefined) finding.line = line;
  if (column !== undefined) finding.column = column;
  result.findings.push(finding);
}

const FIELD_BY_LABEL: Record<string, FieldName> = {
  "scenario id": "Scenario ID",
  "feature id": "Feature ID",
  "verification method": "Verification method",
  environment: "Environment",
  preconditions: "Preconditions",
  "expected behavior": "Expected behavior",
  "actual behavior": "Actual behavior",
  result: "Result",
  "sanitized evidence paths": "Sanitized evidence paths",
  limitations: "Limitations",
};

function parseScenarios(text: string): ParsedProof {
  const fields = FIELD_BY_LABEL;
  const scenarios: Scenario[] = [];
  const preambleLines: number[] = [];
  let current: Scenario | null = null;
  let activeEvidence = false;

  for (const [index, line] of text.split(/\r\n|\n|\r/).entries()) {
    const match = line.trim().match(/^(?:[-*]\s+)?([^:]+):\s*(.*)$/);
    const label = match?.[1].replaceAll("**", "").trim().toLowerCase();
    const field = label && Object.prototype.hasOwnProperty.call(fields, label)
      ? fields[label]
      : undefined;
    if (field === "Scenario ID") {
      if (current) scenarios.push(current);
      current = { line: index + 1, fields: new Map(), duplicateFields: [], evidenceLines: [] };
      activeEvidence = false;
    }
    if (field && !current) {
      preambleLines.push(index + 1);
      activeEvidence = false;
      continue;
    }
    if (field && current) {
      const value = match?.[2] ?? "";
      if (current.fields.has(field)) current.duplicateFields.push(field);
      current.fields.set(field, value.trim());
      activeEvidence = field === "Sanitized evidence paths";
      if (field === "Sanitized evidence paths" && value.trim()) {
        current.evidenceLines.push({ text: value.trim(), line: index + 1 });
      }
    } else if (current && activeEvidence && line.trim()) {
      current.evidenceLines.push({ text: line.trim(), line: index + 1 });
    } else if (line.trim()) {
      activeEvidence = false;
    }
  }
  if (current) scenarios.push(current);
  return { scenarios, preambleLines };
}

function extractEvidencePaths(scenario: Scenario): EvidenceExtraction {
  const extraction: EvidenceExtraction = { paths: [], invalidLines: [], traversalLines: [] };
  const entries = scenario.evidenceLines;
  if (scenario.fields.has("Sanitized evidence paths") && entries.length === 0) {
    extraction.invalidLines.push(scenario.line);
    return extraction;
  }
  const noneEntries = entries.filter((entry) => entry.text === "none");
  if (noneEntries.length > 0) {
    if (noneEntries.length !== 1 || entries.length !== 1) {
      extraction.invalidLines.push(...noneEntries.map((entry) => entry.line));
    }
    if (noneEntries.length === 1 && entries.length === 1) return extraction;
  }
  for (const entry of entries) {
    const normalized = entry.text;
    if (normalized === "none") continue;
    if (/(?:^|[\/\\])\.\.(?:[\/\\]|$)/.test(normalized) ||
      /(?:^|\s)(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(normalized)) {
      extraction.traversalLines.push(entry.line);
    }
    if (
      !EVIDENCE_PATH_PATTERN.test(normalized) ||
      /[.,:;!?-]$/.test(normalized) ||
      normalized.endsWith("/") ||
      normalized.includes("//") ||
      /(?:^|\/)\.(?:\/|$)/.test(normalized)
    ) {
      extraction.invalidLines.push(entry.line);
      continue;
    }
    extraction.paths.push({ raw: normalized, line: entry.line });
  }
  return extraction;
}

function snapshotFile(info: Awaited<ReturnType<typeof lstat>>): FileSnapshot {
  return {
    dev: info.dev,
    ino: info.ino,
    size: info.size,
    mtimeMs: info.mtimeMs,
    ctimeMs: info.ctimeMs,
    nlink: info.nlink,
  };
}

async function readSmallText(file: string, readContents = true): Promise<SafeTextRead> {
  const info = await lstat(file);
  if (!info.isFile()) return { text: null, hardLinked: false, regular: false, snapshot: null };
  if (info.nlink !== 1) return { text: null, hardLinked: true, regular: false, snapshot: null };
  if (fsConstants.O_NOFOLLOW === undefined) {
    return { text: null, hardLinked: false, regular: false, snapshot: null };
  }

  let handle: OpenFileHandle;
  try {
    const flags = fsConstants.O_RDONLY |
      fsConstants.O_NOFOLLOW |
      (fsConstants.O_NONBLOCK ?? 0);
    handle = await open(file, flags);
  } catch {
    return { text: null, hardLinked: false, regular: false, snapshot: null };
  }
  try {
    const openedInfo = await handle.stat();
    if (!openedInfo.isFile()) {
      return { text: null, hardLinked: false, regular: false, snapshot: null };
    }
    if (openedInfo.nlink !== 1) {
      return { text: null, hardLinked: true, regular: false, snapshot: null };
    }
    const openedSnapshot = snapshotFile(openedInfo);
    if (!readContents || openedInfo.size > MAX_TEXT_BYTES) {
      return { text: null, hardLinked: false, regular: true, snapshot: openedSnapshot };
    }

    const capacity = Math.min(MAX_TEXT_BYTES + 1, Math.max(1, openedInfo.size + 1));
    const bytes = new Uint8Array(capacity);
    let bytesRead = 0;
    while (bytesRead < capacity) {
      const read = await handle.read(bytes, bytesRead, capacity - bytesRead, bytesRead);
      if (read.bytesRead === 0) break;
      bytesRead += read.bytesRead;
    }
    if (bytesRead > MAX_TEXT_BYTES || (bytesRead === capacity && capacity < MAX_TEXT_BYTES + 1)) {
      return { text: null, hardLinked: false, regular: true, snapshot: openedSnapshot };
    }

    const finalInfo = await handle.stat();
    if (finalInfo.nlink !== 1) {
      return { text: null, hardLinked: true, regular: false, snapshot: null };
    }
    if (
      finalInfo.dev !== openedInfo.dev ||
      finalInfo.ino !== openedInfo.ino ||
      finalInfo.size !== openedInfo.size ||
      finalInfo.mtimeMs !== openedInfo.mtimeMs ||
      finalInfo.ctimeMs !== openedInfo.ctimeMs
    ) return { text: null, hardLinked: false, regular: true, snapshot: null };

    const content = bytes.subarray(0, bytesRead);
    const finalSnapshot = snapshotFile(finalInfo);
    if (content.includes(0)) {
      return { text: null, hardLinked: false, regular: true, snapshot: finalSnapshot };
    }
    try {
      return {
        text: new TextDecoder("utf-8", { fatal: true }).decode(content),
        hardLinked: false,
        regular: true,
        snapshot: finalSnapshot,
      };
    } catch {
      return { text: null, hardLinked: false, regular: true, snapshot: finalSnapshot };
    }
  } finally {
    await handle.close();
  }
}
function isExactRedactedValue(value: string): boolean {
  const normalized = value.trim();
  if (REDACTED_VALUES.has(normalized)) return true;
  if (normalized.length < 2) return false;
  const quote = normalized[0];
  return (quote === "\"" || quote === "'") &&
    normalized[normalized.length - 1] === quote &&
    REDACTED_VALUES.has(normalized.slice(1, -1));
}

function isSafeCredentialScheme(value: string): boolean {
  let normalized = value.trim();
  if (
    normalized.length >= 2 &&
    (normalized[0] === "\"" || normalized[0] === "'") &&
    normalized[normalized.length - 1] === normalized[0]
  ) normalized = normalized.slice(1, -1);
  const match = /^(?:Basic|Bearer)\s+(.+)$/i.exec(normalized);
  return match !== null && isExactRedactedValue(match[1]);
}

function decodeUrlComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function isSafeSensitiveField(key: string, value: string): boolean {
  return isExactRedactedValue(value) ||
    (key.toLowerCase() === "authorization" && isSafeCredentialScheme(value));
}

function isUrlWrapperPunctuation(value: string): boolean {
  for (const character of value) {
    if (!/\s/.test(character) && !")]},.;!?".includes(character)) return false;
  }
  return true;
}

function hasMatchingUrlQuote(
  line: string,
  index: number,
  quote: string,
  match: RegExpMatchArray,
): boolean {
  const openingIndex = match[0][0] === quote
    ? index
    : line.slice(0, index).lastIndexOf(quote);
  if (openingIndex < 0) return false;
  const preceding = line[openingIndex - 1] ?? "";
  if (
    openingIndex > 0 &&
    !/\s/.test(preceding) &&
    !":=([{<".includes(preceding)
  ) return false;
  if (/(?:https?):\/\/[^\s]*$/i.test(line.slice(0, openingIndex))) return false;
  const contentStart = openingIndex + 1;
  if (!/^https?:\/\//i.test(line.slice(contentStart))) return false;
  return !/\s/.test(line.slice(contentStart, index));
}
type MarkdownFenceContainer =
  | { kind: "blockquote" }
  | { kind: "list"; indent: number };
type MarkdownFence = {
  marker: string;
  length: number;
  containers: MarkdownFenceContainer[];
};

function stripFenceContainers(
  line: string,
  containers: readonly MarkdownFenceContainer[],
): string | null {
  let content = line;
  for (const container of containers) {
    if (container.kind === "blockquote") {
      const prefix = /^ {0,3}>[ \t]?/.exec(content);
      if (!prefix) return null;
      content = content.slice(prefix[0].length);
      continue;
    }
    const indentation = " ".repeat(container.indent);
    if (!content.startsWith(indentation)) return null;
    content = content.slice(container.indent);
  }
  return content;
}

function findMarkdownFencedLines(lines: readonly string[]): boolean[] {
  const fencedLines = new Array<boolean>(lines.length).fill(false);
  let openingFence: MarkdownFence | null = null;
  let listContinuationIndent: number | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    let content = lines[index];
    if (openingFence !== null) {
      const stripped = stripFenceContainers(content, openingFence.containers);
      if (stripped !== null) {
        content = stripped;
        fencedLines[index] = true;
        const closingFence = /^ {0,3}(`+|~+)[ \t]*$/.exec(content)?.[1];
        if (
          closingFence?.[0] === openingFence.marker &&
          closingFence.length >= openingFence.length
        ) openingFence = null;
        continue;
      }
      openingFence = null;
    }

    const containers: MarkdownFenceContainer[] = [];
    let hasListItem = false;
    while (true) {
      const quote = /^ {0,3}>[ \t]?/.exec(content);
      if (quote) {
        containers.push({ kind: "blockquote" });
        content = content.slice(quote[0].length);
        continue;
      }
      const list = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/.exec(content);
      if (!list) break;
      containers.push({ kind: "list", indent: list[0].length });
      listContinuationIndent = list[0].length;
      hasListItem = true;
      content = content.slice(list[0].length);
    }

    if (!hasListItem && listContinuationIndent !== null) {
      const indentation = " ".repeat(listContinuationIndent);
      if (content.startsWith(indentation)) {
        const continuation = content.slice(listContinuationIndent);
        if (/^ {0,3}(`{3,}|~{3,})/.test(continuation)) {
          containers.push({ kind: "list", indent: listContinuationIndent });
          content = continuation;
        }
      } else if (content.trim()) {
        listContinuationIndent = null;
      }
    }

    const opener = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (!opener || (opener[1][0] === "`" && opener[2].includes("`"))) continue;
    fencedLines[index] = true;
    openingFence = {
      marker: opener[1][0],
      length: opener[1].length,
      containers,
    };
  }
  return fencedLines;
}

function isMarkdownBlankLine(line: string): boolean {
  let content = line;
  while (true) {
    const quote = /^ {0,3}>[ \t]?/.exec(content);
    if (!quote) break;
    content = content.slice(quote[0].length);
  }
  return !content.trim();
}
function findMarkdownMultilineCodeLines(
  lines: readonly string[],
  fencedLines: readonly boolean[],
): boolean[] {
  const multilineLines = new Array<boolean>(lines.length).fill(false);
  const runs: (MarkdownBacktickRun & { line: number; segment: number })[] = [];
  let segment = 0;
  for (let line = 0; line < lines.length; line += 1) {
    const blockCode = fencedLines[line] || /^(?: {4}|\t)/.test(lines[line]);
    if (blockCode || isMarkdownBlankLine(lines[line])) {
      segment += 1;
      continue;
    }
    if (
      line > 0 &&
      (fencedLines[line - 1] || /^(?: {4}|\t)/.test(lines[line - 1]))
    ) segment += 1;
    for (const run of findMarkdownBacktickRuns(lines[line])) {
      runs.push({ ...run, line, segment });
    }
  }

  const nextMatchingRun = new Array<number>(runs.length).fill(-1);
  const nextRunByKey = new Map<string, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    const openerLength = run.length - Number(run.escapedFirst);
    if (openerLength > 0) {
      nextMatchingRun[index] =
        nextRunByKey.get(`${run.segment}:${openerLength}`) ?? -1;
    }
    nextRunByKey.set(`${run.segment}:${run.length}`, index);
  }

  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    const openerLength = run.length - Number(run.escapedFirst);
    const closingRun = nextMatchingRun[index];
    if (openerLength === 0 || closingRun < 0) continue;
    const closingLine = runs[closingRun].line;
    if (run.line !== closingLine) {
      for (let line = run.line; line <= closingLine; line += 1) {
        multilineLines[line] = true;
      }
    }
    index = closingRun;
  }
  return multilineLines;
}
type MarkdownLabel = { start: number };
type MarkdownDestination = {
  start: number;
  depth: number;
  labelStart: number;
  labelEnd: number;
  labelStackDepth: number;
};

function startsMarkdownHtmlTag(line: string, index: number): boolean {
  let cursor = index + 1;
  if (line[cursor] === "/") cursor += 1;
  if (!/[A-Za-z]/.test(line[cursor] ?? "")) return false;
  cursor += 1;
  while (/[A-Za-z0-9-]/.test(line[cursor] ?? "")) cursor += 1;
  return cursor === line.length || /[\s/>]/.test(line[cursor]);
}

function findMarkdownHtmlContextLines(
  lines: readonly string[],
  fencedLines: readonly boolean[],
  multilineCodeLines: readonly boolean[],
): boolean[] {
  const blockedLines = new Array<boolean>(lines.length).fill(false);
  let insideTag = false;
  let tagQuote = "";
  let insideComment = false;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (fencedLines[lineIndex] || multilineCodeLines[lineIndex] ||
      /^(?: {4}|\t)/.test(line)) {
      if (insideTag || insideComment) blockedLines[lineIndex] = true;
      continue;
    }
    const startsInsideHtmlContext = insideTag || insideComment;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (insideComment) {
        if (line.startsWith("-->", index)) {
          insideComment = false;
          index += 2;
        }
      } else if (insideTag) {
        if (tagQuote) {
          if (character === tagQuote) tagQuote = "";
        } else if (character === "\"" || character === "'") {
          tagQuote = character;
        } else if (character === ">") {
          insideTag = false;
        }
      } else if (line.startsWith("<!--", index)) {
        insideComment = true;
        index += 3;
      } else if (character === "<" && startsMarkdownHtmlTag(line, index)) {
        insideTag = true;
      }
    }
    if (startsInsideHtmlContext || insideTag || insideComment) {
      blockedLines[lineIndex] = true;
    }
  }
  return blockedLines;
}

function startsMarkdownUrl(line: string, index: number): boolean {
  return /^https?:\/\//i.test(line.slice(index, index + 8));
}

function findMarkdownUrlClosers(line: string): number[] {
  const closers: number[] = [];
  const codeSpans = findMarkdownCodeSpans(line);
  const labelStarts: MarkdownLabel[] = [];
  let codeSpanIndex = 0;
  let pendingLabel: { start: number; end: number } | null = null;
  let destination: MarkdownDestination | null = null;
  let angleStart = -1;
  let backslashRun = 0;
  let htmlTag = false;
  let htmlTagQuote = "";
  let htmlComment = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (htmlComment) {
      while (codeSpans[codeSpanIndex]?.start <= index) codeSpanIndex += 1;
      if (line.startsWith("-->", index)) {
        htmlComment = false;
        index += 2;
      }
      continue;
    }
    if (!htmlTag && line.startsWith("<!--", index)) {
      htmlComment = true;
      angleStart = -1;
      index += 3;
      continue;
    }
    if (htmlTag) {
      while (codeSpans[codeSpanIndex]?.start <= index) codeSpanIndex += 1;
      if (htmlTagQuote) {
        if (character === htmlTagQuote) htmlTagQuote = "";
      } else if (character === "\"" || character === "'") {
        htmlTagQuote = character;
      } else if (character === ">") {
        htmlTag = false;
      }
      continue;
    }

    const codeSpan = codeSpans[codeSpanIndex];
    if (codeSpan?.start === index) {
      codeSpanIndex += 1;
      if (destination !== null) {
        labelStarts.length = destination.labelStackDepth;
        destination = null;
      }
      pendingLabel = null;
      angleStart = -1;
      backslashRun = 0;
      index = codeSpan.end - 1;
      continue;
    }

    if (character === "\\") {
      backslashRun += 1;
      continue;
    }
    const escaped = backslashRun % 2 === 1;
    backslashRun = 0;
    if (escaped) continue;

    if (destination === null) {
      if (character === "<") {
        if (startsMarkdownHtmlTag(line, index)) {
          htmlTag = true;
          angleStart = -1;
          continue;
        }
        angleStart = startsMarkdownUrl(line, index + 1) ? index : -1;
      } else if (character === ">") {
        if (
          angleStart >= 0 &&
          MARKDOWN_URL_PATTERN.test(line.slice(angleStart + 1, index))
        ) closers.push(index);
        angleStart = -1;
      }
    }

    if (destination !== null) {
      if (/\s/.test(character)) {
        labelStarts.length = destination.labelStackDepth;
        destination = null;
        pendingLabel = null;
        continue;
      }
      if (character === "(") destination.depth += 1;
      else if (character === ")") {
        destination.depth -= 1;
        if (destination.depth === 0) {
          const validDestination =
            destination.labelStart < destination.labelEnd &&
            MARKDOWN_URL_PATTERN.test(line.slice(destination.start, index));
          if (validDestination) closers.push(index);
          labelStarts.length = destination.labelStackDepth;
          destination = null;
        }
      }
      continue;
    }

    if (pendingLabel !== null) {
      if (character === "(") {
        destination = {
          start: index + 1,
          depth: 1,
          labelStart: pendingLabel.start,
          labelEnd: pendingLabel.end,
          labelStackDepth: labelStarts.length,
        };
        pendingLabel = null;
        continue;
      }
      pendingLabel = null;
    }

    if (character === "[") {
      labelStarts.push({ start: index });
    } else if (character === "]" && labelStarts.length > 0) {
      const label = labelStarts.pop()!;
      if (line[index + 1] === "(") {
        pendingLabel = { start: label.start + 1, end: index };
      }
    }
  }
  return closers;
}
function quoteForRedactedUrlMarker(rawValue: string): string | null {
  for (const quote of ["\"", "'"]) {
    const quoteIndex = rawValue.indexOf(quote);
    if (quoteIndex < 0) continue;
    const marker = decodeUrlComponent(rawValue.slice(0, quoteIndex));
    const suffix = rawValue.slice(quoteIndex + 1);
    if (REDACTED_VALUES.has(marker) && isUrlWrapperPunctuation(suffix)) {
      return quote;
    }
  }
  return null;
}

function isSafeQuotedUrlMarker(
  line: string,
  match: RegExpMatchArray,
  rawValue: string,
): boolean {
  const quote = quoteForRedactedUrlMarker(rawValue);
  if (quote === null) return false;
  const index = match.index ?? 0;
  return hasMatchingUrlQuote(line, index, quote, match);
}
type MarkdownCodeSpan = { start: number; end: number };
type MarkdownBacktickRun = {
  start: number;
  end: number;
  length: number;
  escapedFirst: boolean;
};

function findMarkdownBacktickRuns(line: string): MarkdownBacktickRun[] {
  const runs: MarkdownBacktickRun[] = [];
  let backslashRun = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\\") {
      backslashRun += 1;
      continue;
    }
    const escapedFirst = backslashRun % 2 === 1;
    backslashRun = 0;
    if (character !== "`") continue;
    let end = index + 1;
    while (line[end] === "`") end += 1;
    runs.push({ start: index, end, length: end - index, escapedFirst });
    index = end - 1;
  }
  return runs;
}

function findMarkdownCodeSpans(line: string): MarkdownCodeSpan[] {
  const runs = findMarkdownBacktickRuns(line);
  const nextMatchingRun = new Array<number>(runs.length).fill(-1);
  const nextRunByLength = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    const openerLength = run.length - Number(run.escapedFirst);
    if (openerLength > 0) {
      nextMatchingRun[index] = nextRunByLength.get(openerLength) ?? -1;
    }
    nextRunByLength.set(run.length, index);
  }

  const spans: MarkdownCodeSpan[] = [];
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    const openerLength = run.length - Number(run.escapedFirst);
    const closingRun = nextMatchingRun[index];
    if (openerLength === 0 || closingRun < 0) continue;
    spans.push({
      start: run.start + Number(run.escapedFirst),
      end: runs[closingRun].end,
    });
    index = closingRun;
  }
  return spans;
}

function markdownCloserIndex(closers: readonly number[], position: number): number {
  let low = 0;
  let high = closers.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (closers[middle] < position) low = middle + 1;
    else high = middle;
  }
  return low;
}

function isMarkdownCloser(closers: readonly number[], position: number): boolean {
  const index = markdownCloserIndex(closers, position);
  return index < closers.length && closers[index] === position;
}


function isSafeMarkdownWrappedUrlMarker(
  markdownClosers: readonly number[],
  match: RegExpMatchArray,
  rawValue: string,
): boolean {
  const matchEnd = (match.index ?? 0) + match[0].length;
  const valueStart = matchEnd - rawValue.length;
  const searchLimit = Math.min(
    rawValue.length - 1,
    MAX_ENCODED_REDACTED_MARKER_LENGTH,
  );
  for (let index = 1; index <= searchLimit; index += 1) {
    const closer = rawValue[index];
    if (closer !== ")" && closer !== ">") continue;
    if (!REDACTED_VALUES.has(decodeUrlComponent(rawValue.slice(0, index)))) continue;
    if (isMarkdownCloser(markdownClosers, valueStart + index)) return true;
  }
  return false;
}

function isSafeSensitiveQueryValue(
  line: string,
  match: RegExpMatchArray,
  markdownClosers?: readonly number[],
  allowQuotedUrlWrapper = true,
): boolean {
  const rawValue = match[2];
  const value = decodeUrlComponent(rawValue);
  return REDACTED_VALUES.has(value) ||
    (markdownClosers !== undefined &&
      isSafeMarkdownWrappedUrlMarker(markdownClosers, match, rawValue)) ||
    (allowQuotedUrlWrapper && isSafeQuotedUrlMarker(line, match, rawValue));
}

function isSafeResetPathMatch(
  line: string,
  match: RegExpMatchArray,
  markdownClosers?: readonly number[],
  allowQuotedUrlWrapper = true,
): boolean {
  const token = match[1];
  return REDACTED_VALUES.has(token) ||
    (markdownClosers !== undefined &&
      isSafeMarkdownWrappedUrlMarker(markdownClosers, match, token)) ||
    (allowQuotedUrlWrapper && isSafeQuotedUrlMarker(line, match, token));
}

function markdownLabelClosingMarkerLength(
  line: string,
  field: RegExpMatchArray,
  valueStart: number,
): number {
  const keyStart = field[0].lastIndexOf(field[1]);
  if (keyStart < 0) return 0;
  const openings = [...field[0].slice(0, keyStart).matchAll(/`+|\*+|_+/g)]
    .map((match) => match[0]);
  const keyEnd = keyStart + field[1].length;
  const afterKey = field[0].slice(keyEnd);
  const colonOffset = afterKey.search(/[:=]/);
  if (colonOffset < 0) return 0;
  const priorClosers = [...afterKey.slice(0, colonOffset).matchAll(/`+|\*+|_+/g)]
    .map((match) => match[0]);
  for (const closer of priorClosers) {
    if (openings.pop() !== closer) return 0;
  }
  if (openings.length === 0) return 0;
  const expected = openings.reverse().join("");
  const closing = /^([`*_]{1,8})[ \t]*/.exec(line.slice(valueStart));
  return closing?.[1] === expected ? closing[0].length : 0;
}

function findSensitiveUrlInLine(
  line: string,
  markdown: boolean,
  allowMarkdownWrappers = markdown,
): number | null {
  const allowUrlWrappers = !markdown || allowMarkdownWrappers;
  let scopeStart = 0;
  while (true) {
    const pipe = markdown ? line.indexOf("|", scopeStart) : -1;
    const scopeEnd = pipe < 0 ? line.length : pipe;
    const scope = markdown ? line.slice(scopeStart, scopeEnd) : line;
    const queryLine = scope.replace(HTML_PARAMETER_SEPARATOR_PATTERN, "&");
    const queryClosers = allowMarkdownWrappers ? findMarkdownUrlClosers(queryLine) : [];
    let querySegmentStart = 0;

    for (
      let closerIndex = 0;
      closerIndex <= queryClosers.length;
      closerIndex += 1
    ) {
      const querySegmentEnd = closerIndex < queryClosers.length
        ? queryClosers[closerIndex]
        : queryLine.length;
      const querySegment = queryLine.slice(querySegmentStart, querySegmentEnd);
      for (const pattern of SENSITIVE_URL_PARAMETER_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(querySegment)) !== null) {
          match.index += querySegmentStart;
          const key = decodeUrlComponent(match[1]).toLowerCase();
          if (SENSITIVE_JSON_KEYS.test(key) &&
            !isSafeSensitiveQueryValue(
              queryLine,
              match,
              allowMarkdownWrappers ? queryClosers : undefined,
              allowUrlWrappers,
            )) {
            return scopeStart + match.index;
          }
        }
      }
      if (closerIndex < queryClosers.length) {
        querySegmentStart = querySegmentEnd + 1;
      }
    }

    const scopeClosers = allowMarkdownWrappers
      ? queryLine === scope
        ? queryClosers
        : findMarkdownUrlClosers(scope)
      : [];
    let resetSegmentStart = 0;
    for (
      let closerIndex = 0;
      closerIndex <= scopeClosers.length;
      closerIndex += 1
    ) {
      const resetSegmentEnd = closerIndex < scopeClosers.length
        ? scopeClosers[closerIndex]
        : scope.length;
      const resetSegment = scope.slice(resetSegmentStart, resetSegmentEnd);
      RESET_LINK_PATTERN.lastIndex = 0;
      let resetMatch: RegExpExecArray | null;
      while ((resetMatch = RESET_LINK_PATTERN.exec(resetSegment)) !== null) {
        resetMatch.index += resetSegmentStart;
        if (!isSafeResetPathMatch(
          scope,
          resetMatch,
          allowMarkdownWrappers ? scopeClosers : undefined,
          allowUrlWrappers,
        )) {
          return scopeStart + resetMatch.index;
        }
      }
      if (closerIndex < scopeClosers.length) {
        resetSegmentStart = resetSegmentEnd + 1;
      }
    }

    if (pipe < 0) return null;
    scopeStart = pipe + 1;
  }
}


function findSensitiveText(
  text: string,
  markdown = false,
): number | null {
  const lines = text.split(/\r\n|\n|\r/);
  const fencedCodeLines = markdown ? findMarkdownFencedLines(lines) : [];
  const multilineCodeLines = markdown
    ? findMarkdownMultilineCodeLines(lines, fencedCodeLines)
    : [];
  const htmlContextLines = markdown
    ? findMarkdownHtmlContextLines(lines, fencedCodeLines, multilineCodeLines)
    : [];
  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const lineEnd = offset + line.length;
    const nextOffset = text.startsWith("\r\n", lineEnd) ? lineEnd + 2 :
      text[lineEnd] === "\r" || text[lineEnd] === "\n" ? lineEnd + 1 : lineEnd;
    SENSITIVE_TEXT_FIELD_PATTERN.lastIndex = 0;
    const fields = [...line.matchAll(SENSITIVE_TEXT_FIELD_PATTERN)];
    const continuation: string[] = [];
    const fieldIndent = line.length - line.trimStart().length;
    if (!markdown && fields.length > 0) {
      for (let next = lineIndex + 1; next < lines.length; next += 1) {
        const nextLine = lines[next];
        const nextIndent = nextLine.length - nextLine.trimStart().length;
        if (FIELD_LABEL_PATTERN.test(nextLine) && nextIndent <= fieldIndent) break;
        continuation.push(nextLine);
      }
    }

    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const field = fields[fieldIndex];
      let fieldStart = (field.index ?? 0) + field[0].length;
      if (markdown) {
        fieldStart += markdownLabelClosingMarkerLength(line, field, fieldStart);
      }
      const fieldEnd = fields[fieldIndex + 1]?.index ?? line.length;
      const rawInlineValue = line.slice(fieldStart, fieldEnd);
      const cellBoundary = markdown ? rawInlineValue.indexOf("|") : -1;
      const inlineValue = cellBoundary < 0
        ? rawInlineValue
        : rawInlineValue.slice(0, cellBoundary);
      const fieldValue = [
        inlineValue,
        ...(fieldIndex === fields.length - 1 ? continuation : []),
      ].join("\n");
      if (fieldValue.trim() && !isSafeSensitiveField(field[1], fieldValue)) {
        return offset + (field.index ?? 0);
      }
    }

    const allowMarkdownWrappers = markdown &&
      !fencedCodeLines[lineIndex] &&
      !multilineCodeLines[lineIndex] &&
      !htmlContextLines[lineIndex] &&
      !/^(?: {4}|\t)/.test(line);
    const sensitiveUrlIndex = findSensitiveUrlInLine(
      line,
      markdown,
      allowMarkdownWrappers,
    );
    if (sensitiveUrlIndex !== null) return offset + sensitiveUrlIndex;

    CREDENTIAL_SCHEME_PATTERN.lastIndex = 0;
    const schemes = [...line.matchAll(CREDENTIAL_SCHEME_PATTERN)];
    let fieldCursor = 0;
    let pipeCursor = 0;
    const pipePositions = markdown && schemes.length > 0 && line.includes("|")
      ? [...line.matchAll(/\|/g)].map((match) => match.index ?? 0)
      : [];
    for (let schemeIndex = 0; schemeIndex < schemes.length; schemeIndex += 1) {
      const scheme = schemes[schemeIndex];
      const start = scheme.index ?? 0;
      while (
        fieldCursor < fields.length &&
        (fields[fieldCursor].index ?? 0) <= start
      ) fieldCursor += 1;
      const nextSensitiveField = fields[fieldCursor];
      const end = Math.min(
        schemes[schemeIndex + 1]?.index ?? line.length,
        nextSensitiveField?.index ?? line.length,
      );
      while (
        pipeCursor < pipePositions.length &&
        pipePositions[pipeCursor] < start + scheme[0].length
      ) pipeCursor += 1;
      const cellBoundary = pipePositions[pipeCursor] ?? -1;
      const valueEnd = cellBoundary >= 0 && cellBoundary < end ? cellBoundary : end;
      const value = `${scheme[0]}${line.slice(start + scheme[0].length, valueEnd)}`;
      if (!isSafeCredentialScheme(value)) return offset + start;
    }

    for (const pattern of SENSITIVE_CONTENT_PATTERNS) {
      const match = pattern.exec(line);
      if (match) return offset + match.index;
    }

    offset = nextOffset;
  }
  return null;
}

function markdownReviewWarnings(text: string): MarkdownWarning[] {
  const warnings: MarkdownWarning[] = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;
    if (line.includes("|")) {
      warnings.push({ code: "markdown-pipe-content-needs-human-review", line: lineNumber });
    }
    SENSITIVE_TEXT_FIELD_PATTERN.lastIndex = 0;
    for (const field of line.matchAll(SENSITIVE_TEXT_FIELD_PATTERN)) {
      warnings.push({
        code: "markdown-sensitive-field-needs-human-review",
        line: lineNumber,
        column: (field.index ?? 0) + field[0].lastIndexOf(field[1]) + 1,
      });
    }
  }
  return warnings;
}

function hasSensitiveJsonValue(value: unknown): boolean {
  const pending: Array<{ value: unknown; sensitiveKey: string | null }> = [
    { value, sensitiveKey: null },
  ];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;
    const item = current.value;
    if (typeof item === "string") {
      if (
        (current.sensitiveKey && !isSafeSensitiveField(current.sensitiveKey, item)) ||
        findSensitiveText(item) !== null
      ) return true;
      continue;
    }
    if (Array.isArray(item)) {
      for (const child of item) {
        pending.push({ value: child, sensitiveKey: current.sensitiveKey });
      }
      continue;
    }
    if (
      current.sensitiveKey &&
      (typeof item === "number" || typeof item === "boolean")
    ) return true;
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record.name === "string" &&
      typeof record.value === "string" &&
      !isExactRedactedValue(record.value)
    ) return true;
    for (const [key, child] of Object.entries(record)) {
      if (findSensitiveText(key) !== null) return true;
      const sensitiveKey =
        key === "value" && typeof record.name === "string"
          ? "value"
          : SENSITIVE_JSON_KEYS.test(key)
            ? key
            : current.sensitiveKey;
      pending.push({ value: child, sensitiveKey });
    }
  }
  return false;
}

function hasDuplicateJsonKeys(text: string): boolean {
  const objectKeys: Array<Set<string>> = [];
  for (let index = 0; index < text.length;) {
    const character = text[index];
    if (character === "{") {
      objectKeys.push(new Set());
      index += 1;
      continue;
    }
    if (character === "}") {
      objectKeys.pop();
      index += 1;
      continue;
    }
    if (character !== "\"") {
      index += 1;
      continue;
    }
    const start = index;
    index += 1;
    while (index < text.length) {
      if (text[index] === "\\") {
        index += 2;
      } else if (text[index] === "\"") {
        index += 1;
        break;
      } else {
        index += 1;
      }
    }
    const rawString = text.slice(start, index);
    let next = index;
    while (/\s/.test(text[next] ?? "")) next += 1;
    if (text[next] !== ":" || objectKeys.length === 0) continue;
    const key = JSON.parse(rawString) as string;
    const keys = objectKeys[objectKeys.length - 1];
    if (keys.has(key)) return true;
    keys.add(key);
  }
  return false;
}

async function scanEvidenceTree(
  root: string,
  evidenceRoot: string,
  runId: string,
  expectedRunInfo: Awaited<ReturnType<typeof lstat>>,
  result: AuditResult,
): Promise<PinnedEvidenceScan> {
  const files = new Map<string, FileSnapshot>();
  const handles: OpenFileHandle[] = [];
  const directorySnapshots: DirectorySnapshot[] = [];
  const directorySnapshotByHandle = new Map<OpenFileHandle, DirectorySnapshot>();
  const directoryByRelativePath = new Map<string, OpenFileHandle>();
  let proofText: string | null = null;
  let proofFound = false;
  if (fsConstants.O_NOFOLLOW === undefined || fsConstants.O_DIRECTORY === undefined) {
    addFinding(result, "evidence-tree-not-pinned", "warning", root, evidenceRoot);
    return { pinned: false, proofText, files };
  }

  const directoryFlags = fsConstants.O_RDONLY |
    fsConstants.O_DIRECTORY |
    fsConstants.O_NOFOLLOW;
  const descriptorPath = (handle: OpenFileHandle): string => `/proc/self/fd/${handle.fd}`;
  try {
    const rootInfo = await lstat(root);
    const rootHandle = await open(root, directoryFlags);
    handles.push(rootHandle);
    const openedRootInfo = await rootHandle.stat();
    if (
      !rootInfo.isDirectory() ||
      openedRootInfo.dev !== rootInfo.dev ||
      openedRootInfo.ino !== rootInfo.ino
    ) {
      addFinding(result, "repository-root-changed", "error", root, root);
      return { pinned: false, proofText, files };
    }

    const evidenceParent = await open(
      join(descriptorPath(rootHandle), "verification-evidence"),
      directoryFlags,
    );
    handles.push(evidenceParent);
    const evidenceParentInfo = await evidenceParent.stat();
    const evidenceParentSnapshot: DirectorySnapshot = {
      handle: evidenceParent,
      parent: rootHandle,
      name: "verification-evidence",
      dev: evidenceParentInfo.dev,
      ino: evidenceParentInfo.ino,
      entries: null,
    };
    directorySnapshots.push(evidenceParentSnapshot);
    directorySnapshotByHandle.set(evidenceParent, evidenceParentSnapshot);

    const runDirectory = await open(
      join(descriptorPath(evidenceParent), runId),
      directoryFlags,
    );
    handles.push(runDirectory);
    const openedRunInfo = await runDirectory.stat();
    if (
      !openedRunInfo.isDirectory() ||
      openedRunInfo.dev !== expectedRunInfo.dev ||
      openedRunInfo.ino !== expectedRunInfo.ino
    ) {
      addFinding(result, "run-evidence-directory-changed", "error", root, evidenceRoot);
      return { pinned: false, proofText, files };
    }
    const runDirectorySnapshot: DirectorySnapshot = {
      handle: runDirectory,
      parent: evidenceParent,
      name: runId,
      dev: openedRunInfo.dev,
      ino: openedRunInfo.ino,
      entries: null,
    };
    directorySnapshots.push(runDirectorySnapshot);
    directorySnapshotByHandle.set(runDirectory, runDirectorySnapshot);
    directoryByRelativePath.set("", runDirectory);

    const scanText = (text: string, candidate: string): void => {
      result.counts.textFilesScanned += 1;
      let sensitiveIndex: number | null = null;
      const markdown = extname(candidate).toLowerCase() === ".md";
      if (markdown) {
        for (const warning of markdownReviewWarnings(text)) {
          addFinding(
            result,
            warning.code,
            "warning",
            root,
            candidate,
            warning.line,
            warning.code === "markdown-sensitive-field-needs-human-review"
              ? warning.column
              : undefined,
          );
        }
      }
      if (extname(candidate).toLowerCase() === ".json") {
        try {
          const parsed = JSON.parse(text);
          if (hasSensitiveJsonValue(parsed)) sensitiveIndex = 0;
          if (hasDuplicateJsonKeys(text)) {
            addFinding(result, "json-duplicate-key", "warning", root, candidate);
          }
        } catch {
          addFinding(result, "json-evidence-unparsed", "warning", root, candidate);
          sensitiveIndex = findSensitiveText(text);
        }
      } else {
        sensitiveIndex = findSensitiveText(text, markdown);
      }
      if (sensitiveIndex !== null) {
        const line = 1 + (text.slice(0, sensitiveIndex).match(/\r\n|\r|\n/g)?.length ?? 0);
        addFinding(result, "sensitive-content-candidate", "error", root, candidate, line);
      }
    };

    const visit = async (
      directory: OpenFileHandle,
      prefix: string,
    ): Promise<void> => {
      const entries = await readdir(descriptorPath(directory), { withFileTypes: true });
      const directorySnapshot = directorySnapshotByHandle.get(directory);
      if (!directorySnapshot) throw new Error("Missing pinned directory snapshot");
      directorySnapshot.entries = entries.map((entry) => entry.name).sort();
      for (const entry of entries) {
        if (entry.name.includes("\uFFFD")) {
          addFinding(result, "evidence-filename-ambiguous", "warning", root, evidenceRoot);
          continue;
        }
        const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
        const candidate = join(evidenceRoot, relativePath);
        const isProof = relativePath === "proof.txt";
        if (entry.isSymbolicLink()) {
          if (isProof) proofFound = true;
          addFinding(
            result,
            isProof ? "proof-path-invalid" : "evidence-symlink-not-followed",
            "error",
            root,
            candidate,
          );
          continue;
        }
        if (entry.isDirectory()) {
          if (isProof) {
            proofFound = true;
            addFinding(result, "proof-path-invalid", "error", root, candidate);
            continue;
          }
          let child: OpenFileHandle;
          try {
            child = await open(join(descriptorPath(directory), entry.name), directoryFlags);
          } catch {
            addFinding(result, "evidence-directory-changed-during-scan", "error", root, candidate);
            continue;
          }
          handles.push(child);
          const childInfo = await child.stat();
          if (!childInfo.isDirectory()) {
            addFinding(result, "evidence-directory-changed-during-scan", "error", root, candidate);
          } else {
            const childSnapshot: DirectorySnapshot = {
              handle: child,
              parent: directory,
              name: entry.name,
              dev: childInfo.dev,
              ino: childInfo.ino,
              entries: null,
            };
            directorySnapshots.push(childSnapshot);
            directorySnapshotByHandle.set(child, childSnapshot);
            directoryByRelativePath.set(relativePath, child);
            await visit(child, relativePath);
          }
          continue;
        }
        if (!entry.isFile()) {
          if (isProof) {
            proofFound = true;
            addFinding(result, "proof-path-invalid", "error", root, candidate);
          } else {
            addFinding(result, "evidence-entry-type-unsupported", "warning", root, candidate);
          }
          continue;
        }

        result.counts.evidenceFiles += 1;
        if (isProof) proofFound = true;
        const extension = extname(entry.name).toLowerCase();
        const textFile = TEXT_EXTENSIONS.has(extension);
        let safeRead: SafeTextRead;
        try {
          safeRead = await readSmallText(
            join(descriptorPath(directory), entry.name),
            textFile,
          );
        } catch {
          addFinding(
            result,
            isProof ? "proof-missing-or-too-large" : "evidence-file-changed-during-scan",
            "error",
            root,
            candidate,
          );
          continue;
        }
        if (safeRead.hardLinked) {
          addFinding(
            result,
            isProof ? "proof-hardlink-not-allowed" : "evidence-hardlink-not-allowed",
            "error",
            root,
            candidate,
          );
          continue;
        }
        if (!safeRead.regular) {
          addFinding(
            result,
            isProof ? "proof-path-invalid" : "evidence-file-changed-during-scan",
            "error",
            root,
            candidate,
          );
          continue;
        }
        if (!safeRead.snapshot) {
          addFinding(
            result,
            isProof ? "proof-changed-during-scan" : "evidence-file-changed-during-scan",
            isProof ? "error" : "warning",
            root,
            candidate,
          );
          continue;
        }
        files.set(relativePath, safeRead.snapshot);
        if (!textFile) {
          if (isProof) addFinding(result, "proof-path-invalid", "error", root, candidate);
          else {
            const finding = HUMAN_REVIEW_TEXT_EXTENSIONS.has(extension)
              ? "tabular-evidence-needs-human-review"
              : "binary-evidence-needs-human-review";
            addFinding(result, finding, "warning", root, candidate);
          }
          continue;
        }
        if (safeRead.text === null) {
          addFinding(
            result,
            isProof ? "proof-missing-or-too-large" : "text-evidence-not-scanned-size-or-type",
            isProof ? "error" : "warning",
            root,
            candidate,
          );
          continue;
        }
        if (isProof) proofText = safeRead.text;
        scanText(safeRead.text, candidate);
      }
    };

    await visit(runDirectory, "");
    if (!proofFound) addFinding(result, "proof-missing", "error", root, join(evidenceRoot, "proof.txt"));

    let changed = false;
    try {
      const currentRootInfo = await lstat(root);
      if (
        !currentRootInfo.isDirectory() ||
        currentRootInfo.dev !== rootInfo.dev ||
        currentRootInfo.ino !== rootInfo.ino
      ) changed = true;
    } catch {
      changed = true;
    }
    for (const snapshot of directorySnapshots) {
      try {
        const currentInfo = await lstat(join(descriptorPath(snapshot.parent), snapshot.name));
        if (
          !currentInfo.isDirectory() ||
          currentInfo.dev !== snapshot.dev ||
          currentInfo.ino !== snapshot.ino
        ) changed = true;
      } catch {
        changed = true;
      }
      if (snapshot.entries !== null) {
        try {
          const currentNames = (await readdir(descriptorPath(snapshot.handle), {
            withFileTypes: true,
          })).map((entry) => entry.name).sort();
          if (
            currentNames.length !== snapshot.entries.length ||
            currentNames.some((name, index) => name !== snapshot.entries?.[index])
          ) changed = true;
        } catch {
          changed = true;
        }
      }
    }
    for (const [relativePath, snapshot] of files) {
      const separatorIndex = relativePath.lastIndexOf("/");
      const parentPath = separatorIndex === -1 ? "" : relativePath.slice(0, separatorIndex);
      const parent = directoryByRelativePath.get(parentPath);
      if (!parent) {
        changed = true;
        continue;
      }
      const fileName = relativePath.slice(separatorIndex + 1);
      try {
        const currentInfo = await lstat(join(descriptorPath(parent), fileName));
        if (
          !currentInfo.isFile() ||
          currentInfo.dev !== snapshot.dev ||
          currentInfo.ino !== snapshot.ino ||
          currentInfo.size !== snapshot.size ||
          currentInfo.mtimeMs !== snapshot.mtimeMs ||
          currentInfo.ctimeMs !== snapshot.ctimeMs ||
          currentInfo.nlink !== snapshot.nlink
        ) changed = true;
      } catch {
        changed = true;
      }
    }
    if (changed) {
      addFinding(result, "evidence-tree-changed-during-scan", "warning", root, evidenceRoot);
    }
    return { pinned: true, proofText, files };
  } catch {
    addFinding(result, "evidence-tree-not-pinned", "warning", root, evidenceRoot);
    return { pinned: false, proofText, files };
  } finally {
    for (const handle of handles.reverse()) {
      try {
        await handle.close();
      } catch {
      }
    }
  }
}

async function audit(options: Options): Promise<AuditResult> {
  const result = makeResult(options.runId);
  const root = await realpath(resolve(options.root));
  const evidenceRootCandidate = resolve(root, "verification-evidence", options.runId);
  let evidenceRoot: string;
  let evidenceRootInfo: Awaited<ReturnType<typeof lstat>> | null = null;
  try {
    evidenceRootInfo = await lstat(evidenceRootCandidate);
    if (evidenceRootInfo.isSymbolicLink() || !evidenceRootInfo.isDirectory()) {
      addFinding(result, "run-evidence-directory-invalid", "error", root, evidenceRootCandidate);
      result.audit = "FAIL";
      return result;
    }
    evidenceRoot = await realpath(evidenceRootCandidate);
  } catch {
    addFinding(result, "run-evidence-directory-missing", "error", root, evidenceRootCandidate);
    result.audit = "FAIL";
    return result;
  }
  if (!isWithin(root, evidenceRoot) || evidenceRoot !== evidenceRootCandidate) {
    addFinding(result, "evidence-root-escapes-repository", "error");
    result.audit = "FAIL";
    return result;
  }
  if (!evidenceRootInfo) {
    addFinding(result, "run-evidence-directory-missing", "error", root, evidenceRootCandidate);
    result.audit = "FAIL";
    return result;
  }
  const proofRealPath = resolve(evidenceRoot, "proof.txt");
  const evidenceScan = await scanEvidenceTree(
    root,
    evidenceRoot,
    options.runId,
    evidenceRootInfo,
    result,
  );
  const proofText = evidenceScan.proofText;
  if (!evidenceScan.pinned && proofText === null) {
    result.audit = result.findings.some((finding) => finding.severity === "error")
      ? "FAIL"
      : "INCONCLUSIVE";
    return result;
  }
  if (proofText === null) {
    result.audit = "FAIL";
    return result;
  }
  const scannedEvidence = evidenceScan.files;
  const evidencePathPrefix = `${relative(root, evidenceRoot).split(sep).join("/")}/`;

  const featuresDir = resolve(root, ".omp/skills/verify-central-identity/features");
  const indexPath = resolve(featuresDir, "README.md");
  let indexRealPath: string;
  try {
    indexRealPath = await realpath(indexPath);
  } catch {
    addFinding(result, "feature-index-missing", "error", root, indexPath);
    result.audit = "FAIL";
    return result;
  }
  if (!isWithin(root, indexRealPath)) {
    addFinding(result, "feature-index-escapes-repository", "error", root, indexPath);
    result.audit = "FAIL";
    return result;
  }
  const indexText = await readFile(indexRealPath, "utf8");
  const featureOwners = new Map<string, string>();
  const featureIds = new Set<string>();
  const mapFiles = new Map<string, string>();
  const registryRow = /^\|\s*`([A-Z]+)`\s*\|\s*\[[^\]]+\]\(\.\/([^\s)]+)\)/;

  for (const line of indexText.split(/\r?\n/)) {
    const match = registryRow.exec(line);
    if (!match) continue;
    const [, featureId, fileName] = match;
    if (featureIds.has(featureId)) addFinding(result, "duplicate-feature-id", "error", root, indexRealPath);
    featureIds.add(featureId);
    const mapPath = resolve(featuresDir, fileName);
    if (!isWithin(featuresDir, mapPath)) {
      addFinding(result, "feature-map-path-escapes-directory", "error", root, indexRealPath);
      continue;
    }
    try {
      const mapRealPath = await realpath(mapPath);
      if (!isWithin(featuresDir, mapRealPath)) {
        addFinding(result, "feature-map-symlink-escapes-directory", "error", root, mapPath);
        continue;
      }
      mapFiles.set(featureId, mapRealPath);
    } catch {
      addFinding(result, "feature-map-missing", "error", root, mapPath);
    }
  }
  result.counts.featureMaps = mapFiles.size;

  for (const [featureId, mapPath] of mapFiles) {
    const mapText = await readFile(mapPath, "utf8");
    for (const line of mapText.split(/\r?\n/)) {
      const scenarioMatch = /^\|\s*`([A-Z]+-\d{2})`\s*\|/.exec(line);
      if (!scenarioMatch) continue;
      const scenarioId = scenarioMatch[1];
      if (featureOwners.has(scenarioId)) {
        addFinding(result, "duplicate-scenario-definition", "error", root, mapPath);
      } else {
        featureOwners.set(scenarioId, featureId);
      }
    }
  }
  result.counts.scenarios = featureOwners.size;

  const parsedProof = parseScenarios(proofText);
  const scenarios = parsedProof.scenarios;
  for (const line of parsedProof.preambleLines) {
    addFinding(result, "proof-field-before-scenario", "error", root, proofRealPath, line);
  }
  result.counts.proofEntries = scenarios.length;
  if (scenarios.length === 0) addFinding(result, "proof-has-no-scenario-entries", "error", root, proofRealPath);
  const seen = new Set<string>();


  for (const scenario of scenarios) {
    if (scenario.duplicateFields.length) {
      addFinding(result, "scenario-field-duplicate", "error", root, proofRealPath, scenario.line);
    }
    const value = (field: FieldName): string => scenario.fields.get(field) ?? "";
    for (const field of REQUIRED_FIELDS) {
      if (!scenario.fields.has(field) || (!value(field) && field !== "Sanitized evidence paths")) {
        addFinding(result, "scenario-field-missing", "error", root, proofRealPath, scenario.line);
      }
    }

    const scenarioId = value("Scenario ID").trim();
    if (!/^(?:[A-Z][A-Z0-9]*-\d{2}|IDENTITYDELETE)$/.test(scenarioId)) {
      addFinding(result, "scenario-id-invalid", "error", root, proofRealPath, scenario.line);
      continue;
    }
    if (seen.has(scenarioId)) addFinding(result, "duplicate-scenario-in-proof", "error", root, proofRealPath, scenario.line);
    seen.add(scenarioId);

    const rawFeatureId = value("Feature ID").trim();
    if (!/^[A-Z]+$/.test(rawFeatureId)) {
      addFinding(result, "feature-id-invalid", "error", root, proofRealPath, scenario.line);
    }
    const rawState = value("Result").trim();
    const state = RESULT_STATES.find((candidate) => candidate === rawState);
    if (!state) {
      addFinding(result, "result-state-invalid", "error", root, proofRealPath, scenario.line);
    }

    const legacy = scenarioId === "IDENTITYDELETE";
    if (legacy) {
      const profilePath = mapFiles.get("PROFILE");
      const profileText = profilePath ? await readFile(profilePath, "utf8") : "";
      const documented = /legacy scenario ID `IDENTITYDELETE`/.test(profileText);
      if (!documented || rawFeatureId !== "PROFILE" || (state !== "INCONCLUSIVE" && state !== "NOT_RUN")) {
        addFinding(result, "legacy-scenario-state-invalid", "error", root, proofRealPath, scenario.line);
      } else {
        addFinding(result, "legacy-scenario-id", "warning", root, proofRealPath, scenario.line);
      }
    } else {
      const owner = featureOwners.get(scenarioId);
      if (!owner) addFinding(result, "scenario-id-unknown", "error", root, proofRealPath, scenario.line);
      else if (owner !== rawFeatureId) addFinding(result, "scenario-feature-mismatch", "error", root, proofRealPath, scenario.line);
    }

    const method = value("Verification method").trim();
    const sourceOnly = method === "Source inspection";
    const runtimeMethod = /^Runtime:\s*\S/.test(method);
    const testMethod = /^Automated test:\s*\S/.test(method);
    if (!sourceOnly && !runtimeMethod && !testMethod) {
      addFinding(result, "verification-method-unclassified", "error", root, proofRealPath, scenario.line);
    }
    if (state === "PASS" && sourceOnly) {
      addFinding(result, "source-inspection-is-not-runtime-pass", "error", root, proofRealPath, scenario.line);
    }

    const evidence = extractEvidencePaths(scenario);
    for (const line of evidence.invalidLines) {
      addFinding(result, "evidence-reference-unrecognized", "error", root, proofRealPath, line);
    }
    for (const line of evidence.traversalLines) {
      addFinding(result, "evidence-path-traversal", "error", root, proofRealPath, line);
    }
    const pathRefs = evidence.paths;
    const executedResult = state === "PASS" || state === "FAIL";
    if (executedResult && pathRefs.length === 0) {
      addFinding(result, "executed-result-missing-evidence", "error", root, proofRealPath, scenario.line);
    }
    let hasCurrentRunArtifact = false;
    if ((state === "BLOCKED" || state === "NOT_RUN") && /^(?:none|n\/a|not applicable)?$/i.test(value("Limitations"))) {
      addFinding(result, "blocked-or-not-run-reason-missing", "error", root, proofRealPath, scenario.line);
    }

    for (const { raw, line } of pathRefs) {
      if (raw.includes("$RUN_ID") || raw.includes("<RUN_ID>")) {
        addFinding(result, "unresolved-run-id-in-evidence-path", "error", root, proofRealPath, line);
        continue;
      }
      if (isAbsolute(raw) || /^[A-Za-z]:/.test(raw) || /(?:^|[/\\])\.\.(?:[/\\]|$)/.test(raw)) {
        addFinding(result, "evidence-path-traversal", "error", root, proofRealPath, line);
        continue;
      }
      if (raw.endsWith("/") || raw.includes("//") || /(?:^|\/)\.(?:\/|$)/.test(raw)) {
        addFinding(result, "evidence-path-noncanonical", "error", root, proofRealPath, line);
        continue;
      }
      if (/:\d+(?:-\d+)?$/.test(raw)) {
        addFinding(result, "evidence-line-range-unsupported", "error", root, proofRealPath, line);
        continue;
      }
      if (!raw.startsWith(evidencePathPrefix)) {
        addFinding(result, "evidence-reference-outside-run", "error", root, proofRealPath, line);
        continue;
      }
      const relativeEvidencePath = raw.slice(evidencePathPrefix.length);
      if (relativeEvidencePath === "proof.txt") {
        addFinding(result, "proof-self-reference-not-evidence", "error", root, proofRealPath, line);
        continue;
      }
      if (!scannedEvidence.has(relativeEvidencePath)) {
        addFinding(result, "evidence-reference-not-scanned", "error", root, proofRealPath, line);
        continue;
      }
      if ((runtimeMethod || testMethod) && executedResult) {
        hasCurrentRunArtifact = true;
      }
    }
    if ((runtimeMethod || testMethod) && executedResult && !hasCurrentRunArtifact) {
      addFinding(result, "executed-result-missing-run-artifact", "error", root, proofRealPath, scenario.line);
    }
  }

  const hasErrors = result.findings.some((finding) => finding.severity === "error");
  const hasWarnings = result.findings.some((finding) => finding.severity === "warning");
  result.audit = hasErrors ? "FAIL" : hasWarnings ? "INCONCLUSIVE" : "PASS";
  return result;
}

const options = parseOptions(process.argv.slice(2));
if (options === "help") {
  process.stdout.write("Usage: bun audit-evidence.ts --run-id YYYYMMDDHHMMSS-PID-RANDOM [--root REPO_ROOT]\n");
  process.exitCode = 0;
} else if (!options) {
  process.stdout.write(`${JSON.stringify({ audit: "FAIL", findings: [{ code: "invalid-arguments", severity: "error" }] })}\n`);
  process.exitCode = 2;
} else {
  try {
    const result = await audit(options);
    emit(result, result.audit === "PASS" ? 0 : result.audit === "FAIL" ? 1 : 2);
  } catch {
    emit({
      audit: "FAIL",
      runId: options.runId,
      counts: { featureMaps: 0, scenarios: 0, proofEntries: 0, evidenceFiles: 0, textFilesScanned: 0 },
      findings: [{ code: "audit-io-error", severity: "error" }],
    }, 2);
  }
}
