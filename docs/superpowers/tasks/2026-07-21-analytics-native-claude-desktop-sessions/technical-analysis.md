# Technical Analysis — Surface native Claude Desktop (Cowork) sessions in analytics

Task: `codemie analytics --report --include-external` does not show native Claude Desktop app
"Claude Chat" / "Claude Cowork" usage. User does NOT use the CodeMie proxy — only the native
Desktop Claude app. Wants this usage in analytics the same way native Claude Code CLI usage
already appears.

Layers touched: CLI (analytics command) → analytics native-loader → session adapters / telemetry
discovery → cost enricher / aggregator / report.

> NOTE: This file replaces the earlier speculative draft. All findings below are grounded in the
> actual codebase and the actual on-disk Claude Desktop data on this machine.

## Root cause

Analytics native discovery only scans Claude **Code CLI** logs, never the Claude **Desktop** app.

- `src/cli/commands/analytics/sources/sessions-source.ts` merges tracked `~/.codemie/sessions`
  with native logs from `loadNativeSessions()`.
- `src/cli/commands/analytics/native-loader.ts` (`NATIVE_AGENTS = ['claude','codex']`) discovers
  natives via `AgentRegistry.getAgent(name).getSessionAdapter().discoverSessions()`.
- `src/agents/plugins/claude/claude.session.ts::discoverSessions()` scans **only**
  `~/.claude/projects/<encoded-cwd>/<uuid>.jsonl` (`getProjectsDir()` = `join(homedir(), '.claude', 'projects')`).

The native Claude Desktop app stores its sessions in a completely different root, so they are
never discovered — regardless of `--include-external`.

`--include-external` only toggles whether *already-discovered* native sessions without a CodeMie
ownership marker (`provider === 'native-external'`) are kept (`sessions-source.ts:22`). It cannot
surface sessions that discovery never found.

## Where Claude Desktop stores data (verified on this machine, macOS)

Base dir (already resolved by existing code — `src/telemetry/clients/claude-desktop/claude-desktop.paths.ts`):
- macOS: `~/Library/Application Support/Claude-3p`
- Windows: `%LOCALAPPDATA%\Claude-3p`
- Linux: unsupported (`ConfigurationError`)

Session roots under the base dir:
- `local-agent-mode-sessions/` — **Claude Cowork** ("local agent mode"). Verified present.
- `claude-code-sessions/` — desktop-launched Claude Code sessions (`getClaudeDesktopCodeSessionsRoot()`).

Cowork session layout (verified):
```
local-agent-mode-sessions/<workspaceHash>/<slot>/local_<uuid>.json   ← metadata
local-agent-mode-sessions/<workspaceHash>/<slot>/local_<uuid>/       ← session workspace
    audit.jsonl                                                      ← transcript (preferred)
    .claude/projects/<encoded-cwd>/<cliSessionId>.jsonl              ← nested Claude Code transcript
```
- Metadata `local_<uuid>.json` carries: `sessionId` (`local_…`), `cliSessionId`, `cwd`,
  `userSelectedFolders`, `createdAt`, `lastActivityAt`, `model`, `title`, `isArchived`.
- The nested `.claude/projects/.../<cliSessionId>.jsonl` and the `audit.jsonl` are **standard
  Claude Code JSONL** with full assistant `usage` blocks (`input_tokens`,
  `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`, `service_tier`, …)
  and `model` (`claude-sonnet-4-6`). Verified 24 usage-bearing assistant records in the sample.

"Claude Chat" (plain desktop chat, not Cowork): stored in `Claude-3p/IndexedDB/
app_localhost_0.indexeddb.leveldb/` (Chromium LevelDB, binary, likely cloud-synced). No plain
JSONL transcript, no reliable local per-message token accounting, DB locked while app runs.
Treat as OUT OF SCOPE / infeasible via file parsing for this fix — confirm with user in brainstorm.

## Existing building blocks (reuse — do NOT rebuild)

A full, tested Claude Desktop telemetry stack already exists; it is only wired into the proxy
`DesktopTelemetryRuntime`, not into the analytics native path:

- `src/telemetry/clients/claude-desktop/claude-desktop.discovery.ts`
  `discoverClaudeDesktopSessions(sinceMs): Promise<LocalTelemetryDiscoveredSession[]>`
  - Walks both `local-agent-mode-sessions` and `claude-code-sessions`.
  - Finds `local_*.json` metadata, resolves transcript: prefers nested `audit.jsonl`, else
    `~/.claude/projects/<slug>/<cliSessionId>.jsonl`.
  - Filters by `sinceMs` (`lastActivityAt`/`createdAt`), dedups by `sessionId`.
  - Returns `{ externalSessionId, agentSessionId, transcriptPath, metadataPath,
    workingDirectory, createdAt, updatedAt, model, isArchived }`.
- `src/telemetry/clients/claude-desktop/claude-desktop.parser.ts`
  `parseClaudeDesktopSession(discovered, codemieSessionId): Promise<ParsedSession>`
  - `.jsonl`/`audit.jsonl` → `ClaudeSessionAdapter.parseSessionFile` + timestamp backfill from
    `_audit_timestamp`; `agentName: 'claude-desktop'`. Produces `parsed.metrics`.
- `src/telemetry/clients/claude-desktop/claude-desktop.paths.ts` — path helpers above.
- `src/telemetry/runtime/types.ts::LocalTelemetryDiscoveredSession` — descriptor shape.

Downstream **already** understands `agentName === 'claude-desktop'`:
- `src/cli/commands/analytics/cost/cost-enricher.ts:52` — special-cases `claude-desktop`.
- `src/cli/commands/analytics/cost/usage-readers.ts:458,489,535` — prices Claude-3p audit.jsonl
  / `~/.claude/projects` transcripts under `claude-desktop`.

So cost + aggregation + report need **no changes**. The only gap is discovery wiring.

## Synthesis path (native-loader)

`native-loader.ts::synthesizeRawSession(agentName, descriptor, parsed)`:
- `isCodexFamilyAgent('claude-desktop')` is false → uses the Claude branch.
- Reads `parsed.metrics` (tools, fileOperations, models, skill/agent/command invocations),
  messages, timestamps → builds `RawSessionData` with `agentSessionFile = descriptor.filePath`
  (lets the cost enricher price it) and `startEvent.data.provider = 'native'`.
- `loadNativeSessions()` sets `provider = 'native-external'` when `hasOwnershipMarker` is false
  (line 518) — desktop sessions have no CodeMie marker, so they will be tagged `native-external`
  and therefore shown only with `--include-external`. This matches how untracked native CLI
  sessions behave today, i.e. "same way as Claude Code CLI usage".

## Proposed integration (minimal, for the plan/spec)

Add Claude Desktop discovery into the analytics native path, reusing the telemetry stack:
1. New loader (e.g. `loadDesktopSessions(filter, deps)` in `native-loader.ts`, or a sibling
   module) that calls `discoverClaudeDesktopSessions(sinceMs)` (derive `sinceMs` from the filter
   window like `windowDays()`), maps each `LocalTelemetryDiscoveredSession` → `SessionDescriptor`
   (`sessionId = agentSessionId`, `filePath = transcriptPath`, `projectPath = workingDirectory`,
   `createdAt`, `updatedAt`), calls `parseClaudeDesktopSession(discovered, agentSessionId)`, then
   `synthesizeRawSession('claude-desktop', descriptor, parsed)`.
2. Tag `provider = 'native-external'` (no marker) so `--include-external` controls visibility.
3. Merge into `sessions-source.ts` alongside `loadNativeSessions`, using the same
   `sessionMatchesFilter` + `includeExternal` filters.
4. **Dedup** against: (a) CodeMie-tracked logs (`trackedLogPaths()` by realpath), and (b) the
   plain `claude` native list — when a desktop transcript resolves to a file under
   `~/.claude/projects/<slug>/<cliSessionId>.jsonl`, the plain claude discovery finds the SAME
   file → double count. Dedup by realpath of transcriptPath.

## Testing patterns

- Vitest, dynamic-import mocking (per `.ai-run/guides/testing/testing-patterns.md`).
- `native-loader` is already designed for unit testing via injected `NativeLoaderDeps` (fs- and
  registry-free). Mirror that: inject a desktop deps boundary (discover/parse/realPath) so the
  new loader is testable without touching disk.
- Existing tests to mirror: `sources/__tests__/sessions-source.test.ts`,
  `cost/__tests__/usage-readers.test.ts` (already has claude-desktop cases),
  `telemetry/clients/claude-desktop/__tests__/*`.

## Risk Indicators

1. **Double counting** desktop transcripts that also live under `~/.claude/projects` (code-sessions
   fallback resolution). Must dedup by realpath across desktop + plain-claude lists.
2. **Cross-platform dir name** `Claude-3p` — this is the current app build name; a GA build could
   use `Claude`. `getClaudeDesktopBaseDir()` hardcodes `Claude-3p`; empty plain `Claude/` dir also
   exists on this machine. Confirm expected dir with user / keep to existing helper.
3. **Linux unsupported** by `getClaudeDesktopBaseDir()` (throws) — the new loader must swallow that
   and continue (analytics must never crash on an unsupported platform).
4. **Claude Chat (IndexedDB)** is out of reach via file parsing; setting user expectation matters —
   user explicitly asked for "Claude Chat" too. Clarify in brainstorm.
5. **`--include-external` requirement** — desktop sessions will be `native-external`; user must
   pass `--include-external` (they already do). If they expect them by default, that is a separate
   behavior change to `session-origin-audit` / provider tagging.
6. **Window filter semantics** — `discoverClaudeDesktopSessions` filters by `sinceMs`; must map the
   analytics `--from/--last` window correctly (and the "all" default = very wide window).
7. **Archived Cowork sessions** (`isArchived`) — decide whether to include; today's native CLI has
   no equivalent flag.
8. **Locked/partial audit.jsonl** while the desktop app is running — parse must be best-effort
   (the existing parser already is).
