# Design — Surface native Claude Desktop (Cowork) sessions in analytics

Date: 2026-07-21
Slug: analytics-native-claude-desktop-sessions
Branch: fix/analytics-report-native-sessions

## Problem

`codemie analytics --report --include-external` does not show native Claude Desktop app usage.
The user runs the native Claude Desktop app (Cowork / local-agent-mode), not the CodeMie proxy,
and wants that usage reflected in analytics the same way native Claude Code CLI usage already is.

Root cause: analytics native discovery (`native-loader.ts` → `AgentRegistry` session adapters)
scans only Claude **Code CLI** logs under `~/.claude/projects`. The native Claude **Desktop** app
stores its sessions in a separate root, so they are never discovered — regardless of
`--include-external`. `--include-external` only toggles visibility of already-discovered
`native-external` sessions; it cannot surface sessions discovery never found.

## Scope

In scope:
- Claude Desktop **Cowork** sessions (`local-agent-mode-sessions/`).
- Desktop-launched Claude Code sessions (`claude-code-sessions/`).
- Both have real Claude Code JSONL transcripts (`audit.jsonl` or nested
  `~/.claude/projects/.../<cliSessionId>.jsonl`) carrying full assistant `usage` blocks.

Out of scope:
- Plain **"Claude Chat"** desktop conversations. Verified on disk: the local IndexedDB
  (`Claude-3p/IndexedDB/app_localhost_0.indexeddb.leveldb`) stores only the composer draft
  (`keyval-store` → `tipTapEditorState` / `queuedMessages`). No conversation transcripts, no
  assistant replies, no model, no token counts — chat history is cloud-synced server-side. A
  local parser would surface zero usage, so Chat is infeasible via file parsing and excluded.

## Decisions (agreed)

1. **Chat scope:** Cowork + desktop `claude-code-sessions` only. Chat excluded (no local data).
2. **Archived sessions:** included (no `isArchived` filter). Archived Cowork sessions still
   represent real token spend; matches the "all my usage" intent.
3. **Visibility:** desktop sessions have no CodeMie ownership marker → tagged `native-external`,
   shown only with `--include-external`. Consistent with untracked native CLI sessions. No
   provider-tagging / session-origin behavior change.
4. **Base dir resolution:** analytics-local resolver (proxy path helper behavior untouched).

## Background: the `Claude-3p` directory name

`Claude-3p` is **not** "a third-party app". It is the native Claude Desktop app writing its data
to a directory suffixed by its **deployment mode**. Evidence on disk
(`claude_desktop_config.json`): `"deploymentMode": "3p"`, plus a `custom3pMcpOAuth` block
(third-party MCP connectors: Canva/Notion/Linear/Miro/Netlify/Vercel). The `3p` deployment mode
is the build/channel that enables third-party MCP connectors. Plain `Claude/` is empty because
this install runs in `3p` mode and writes to `Claude-3p/`.

Consequence: the directory suffix is **deployment-mode-dependent** and may differ under other
modes (e.g. enterprise/managed). Hardcoding `Claude-3p` is fragile, so analytics resolves the
base dir dynamically (see resolver below) rather than assuming a fixed suffix.

## Approach

Approach A — a sibling desktop loader in the analytics native path, reusing the existing,
tested Claude Desktop telemetry stack (currently wired only into the proxy
`DesktopTelemetryRuntime`). Rejected alternatives: registering a full `claude-desktop`
`AgentRegistry` plugin (over-engineered — no adapter exists, one analytics path does not justify
it); a standalone module that re-implements the `synthesizeRawSession` glue (duplicates logic
already in `native-loader`).

## Components

### 1. New: `src/cli/commands/analytics/desktop/` (analytics-local)

**`resolveDesktopBaseDir(): string | null`**
- Platform app-support root:
  - macOS: `~/Library/Application Support`
  - Windows: `%LOCALAPPDATA%` (fallback `join(homedir(), 'AppData', 'Local')`)
  - other (Linux): return `null` (unsupported — never throw).
- Glob `Claude*` directories in the root; select the one that contains
  `local-agent-mode-sessions/` or `claude-code-sessions/`.
- Tiebreak: prefer `Claude-3p`, else most-recently-modified.
- None found → default to `join(root, 'Claude-3p')` (matches today's behavior; discovery simply
  finds nothing if it does not exist).

**`loadDesktopSessions(filter?, deps?): Promise<RawSessionData[]>`**
- `sinceMs = filter?.fromDate?.getTime() ?? 0` (0 = "all"; cleaner than the native
  `windowDays` 3650-day placeholder). `discoverClaudeDesktopSessions` skips a session only when
  both `lastActivityAt` and `createdAt` are `< sinceMs`.
- Resolve base dir; if `null` → return `[]`.
- `discoverClaudeDesktopSessions(sinceMs, baseDir)` → for each
  `LocalTelemetryDiscoveredSession` map to a `SessionDescriptor`:
  - `sessionId = agentSessionId`
  - `filePath = transcriptPath`
  - `projectPath = workingDirectory`
  - `createdAt`, `updatedAt`
- `parseClaudeDesktopSession(discovered, agentSessionId)` → `ParsedSession`.
- `synthesizeRawSession('claude-desktop', descriptor, parsed)` — `isCodexFamilyAgent` is false, so
  the Claude branch runs; `agentSessionFile = transcriptPath` lets the cost enricher price it.
- Ownership marker: when `deps.hasOwnershipMarker(transcriptPath)` is false, set
  `startEvent.data.provider = 'native-external'` (same rule as `loadNativeSessions`).
- Archived: included (no `isArchived` filtering).
- Entire body wrapped in try/catch → `[]` on any failure (Linux, missing dir, locked/partial
  `audit.jsonl`). Analytics must never crash on desktop discovery.

**`DesktopLoaderDeps` (injected boundary, mirrors `NativeLoaderDeps`)**
```
interface DesktopLoaderDeps {
  resolveBaseDir(): string | null;
  discover(sinceMs: number, baseDir: string): Promise<LocalTelemetryDiscoveredSession[]>;
  parse(discovered: LocalTelemetryDiscoveredSession, sessionId: string): Promise<ParsedSession | null>;
  realPath(p: string): string;
  hasOwnershipMarker(filePath: string): boolean;
}
```
Real deps delegate to `resolveDesktopBaseDir`, `discoverClaudeDesktopSessions`,
`parseClaudeDesktopSession`, `safeRealPath`, and the existing ownership-marker check. This keeps
the loader unit-testable without touching disk.

### 2. Modified (backward-compatible): telemetry path helpers + discovery

Thread an **optional** `baseDir` parameter so analytics can resolve locally without changing
proxy behavior. Defaults preserve current behavior; proxy callers pass nothing.

- `claude-desktop.paths.ts`
  - `getClaudeDesktopLocalSessionsRoot(baseDir = getClaudeDesktopBaseDir()): string`
  - `getClaudeDesktopCodeSessionsRoot(baseDir = getClaudeDesktopBaseDir()): string`
  - `getClaudeDesktopBaseDir()` unchanged (still throws on Linux — proxy relies on that).
- `claude-desktop.discovery.ts`
  - `discoverClaudeDesktopSessions(sinceMs, baseDir?)` — passes `baseDir` to the root helpers and
    to `loadCompanionMetadata`'s `localRoot`/`codeRoot` resolution. When `baseDir` is omitted,
    behavior is identical to today (proxy unaffected).

### 3. Modified: `sessions-source.ts`

Load desktop sessions alongside native, dedup, then apply the same filter + external gate.

- After collecting `natives` (plain `loadNativeSessions`), call `loadDesktopSessions(filter)`.
- Dedup desktop vs native by realpath via a new `native-loader` helper
  `dedupeDesktopAgainstNative(natives, desktop, realPath)`: build a `Set` of
  `realPath(n.agentSessionFile)` over `natives`; drop any desktop session whose
  `realPath(agentSessionFile)` collides. This prevents double counting when a desktop transcript
  resolves to `~/.claude/projects/<slug>/<cliSessionId>.jsonl` (the same file plain-`claude`
  discovery finds). Desktop sessions resolved to `audit.jsonl` do not collide.
- Apply the existing `sessionMatchesFilter` + `includeExternal` gate to the merged desktop
  results, identical to native.
- Wrap in the existing try/catch (discovery failure → continue with tracked/native sessions).

### Untouched

Proxy `DesktopTelemetryRuntime`, `cost-enricher.ts`, `usage-readers.ts`, aggregator, report —
all already special-case `agentName === 'claude-desktop'`. No changes needed.

## Data flow

```
sessions-source.load()
  ├─ MetricsDataLoader.loadSessions(filter)         (tracked ~/.codemie sessions)
  ├─ loadNativeSessions(filter)                     (plain claude / codex logs)
  └─ loadDesktopSessions(filter)                    (NEW: Claude Desktop Cowork + code-sessions)
        resolveDesktopBaseDir() ──► null? → []
        discoverClaudeDesktopSessions(sinceMs, baseDir)
          → map LocalTelemetryDiscoveredSession → SessionDescriptor
          → parseClaudeDesktopSession → synthesizeRawSession('claude-desktop', …)
          → tag native-external when no ownership marker
     dedupeDesktopAgainstNative(natives, desktop, realPath)  (realpath, avoid double count)
     merge → filter (sessionMatchesFilter + includeExternal)
  → RawSessionData[] → aggregator → report / cost (unchanged)
```

## Error handling

- Unsupported platform (Linux) or missing base dir → `resolveDesktopBaseDir` returns `null` →
  loader returns `[]`. Never throws.
- Any discovery/parse failure (locked/partial `audit.jsonl`, malformed metadata) → best-effort;
  the existing parser/discovery already swallow per-file errors; the loader wraps the whole call
  in try/catch and returns whatever parsed successfully (or `[]`).
- `sessions-source` keeps its try/catch so a total desktop failure never breaks the report.

## Testing (Vitest, dynamic-import mocking — on explicit request only)

Mirror existing patterns:
- `desktop/__tests__/desktop-loader.test.ts` — inject `DesktopLoaderDeps`; assert mapping,
  `native-external` tagging, archived inclusion, `sinceMs` derivation, `null` base → `[]`,
  try/catch resilience.
- `desktop/__tests__/desktop-base-dir.test.ts` — candidate glob selection, `Claude-3p` tiebreak,
  newest-mtime fallback, Linux → `null`.
- `native-loader` dedup helper — realpath collision drops the desktop duplicate; `audit.jsonl`
  path does not collide.
- `sources/sessions-source.test.ts` — desktop merged, deduped, gated by `--include-external`.
- Existing `usage-readers.test.ts` already covers `claude-desktop` pricing — no change.

## Risks

1. Double counting desktop transcripts that also live under `~/.claude/projects` — mitigated by
   realpath dedup across desktop + plain-claude lists.
2. Deployment-mode-dependent dir suffix (`Claude-3p`) — mitigated by dynamic `Claude*` glob
   resolver keyed on the presence of session roots.
3. Linux unsupported — resolver returns `null`, loader returns `[]`.
4. Locked/partial `audit.jsonl` while the desktop app runs — best-effort parse; try/catch.
5. Windows `%LOCALAPPDATA%\Claude*` — path grounded in the reverse-engineered helper already
   shipping in the proxy; resolver globs rather than hardcodes the suffix.

## Out of scope / follow-ups

- Claude Chat (IndexedDB) usage — infeasible via local file parsing; would require an
  authenticated cloud/API path. Separate effort if ever desired.
- Showing desktop sessions by default (without `--include-external`) — a separate provider-tagging
  behavior change, intentionally not done here.
