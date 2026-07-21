# Native Claude Desktop (Cowork) Sessions in Analytics — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface native Claude Desktop Cowork / desktop-launched Claude Code sessions in `codemie analytics --report --include-external`, reusing the existing Claude Desktop telemetry stack.

**Architecture:** Add an analytics-local desktop loader (`loadDesktopSessions`) that resolves the deployment-mode-suffixed base dir dynamically, calls the existing `discoverClaudeDesktopSessions` → `parseClaudeDesktopSession` → `synthesizeRawSession('claude-desktop', …)` chain, tags results `native-external`, and merges into `sessions-source` deduped by realpath against the plain-native list. The proxy path helpers gain an optional `baseDir` param (default preserves current behavior) so analytics can resolve locally without changing proxy behavior.

**Tech Stack:** TypeScript (ES modules, `.js` import extensions, `@/` alias), Vitest with dynamic-import mocking.

**Spec:** `docs/superpowers/tasks/2026-07-21-analytics-native-claude-desktop-sessions/spec.md`

---

## File Structure

- Create: `src/cli/commands/analytics/desktop/desktop-base-dir.ts` — `resolveDesktopBaseDir(): string | null`.
- Create: `src/cli/commands/analytics/desktop/desktop-loader.ts` — `DesktopLoaderDeps`, `realDesktopDeps`, `loadDesktopSessions(filter?, deps?)`.
- Modify: `src/telemetry/clients/claude-desktop/claude-desktop.paths.ts` — add optional `baseDir` param to the two root helpers.
- Modify: `src/telemetry/clients/claude-desktop/claude-desktop.discovery.ts` — add optional `baseDir` param, thread it to root helpers + companion resolution.
- Modify: `src/cli/commands/analytics/native-loader.ts` — export `dedupeDesktopAgainstNative`.
- Modify: `src/cli/commands/analytics/sources/sessions-source.ts` — load + dedup + gate desktop sessions.
- Test: `src/cli/commands/analytics/desktop/__tests__/desktop-base-dir.test.ts`
- Test: `src/cli/commands/analytics/desktop/__tests__/desktop-loader.test.ts`
- Test: `src/cli/commands/analytics/__tests__/native-loader-dedupe.test.ts`
- Test: `src/cli/commands/analytics/sources/__tests__/sessions-source.test.ts` (extend)

> **Testing note:** Tasks below include tests because this plan is executed under the SDLC TDD flow. If the executing session was NOT told to write tests, skip the test steps and keep only the implementation + commit steps.

---

## Task 1: Optional `baseDir` on Claude Desktop path helpers

**Files:**
- Modify: `src/telemetry/clients/claude-desktop/claude-desktop.paths.ts:23-29`

Backward-compatible: default the new param to `getClaudeDesktopBaseDir()`, so existing proxy callers are unchanged.

- [ ] **Step 1: Add optional `baseDir` param to both root helpers**

Replace the two functions:

```typescript
export function getClaudeDesktopLocalSessionsRoot(
  baseDir: string = getClaudeDesktopBaseDir(),
): string {
  return join(baseDir, 'local-agent-mode-sessions');
}

export function getClaudeDesktopCodeSessionsRoot(
  baseDir: string = getClaudeDesktopBaseDir(),
): string {
  return join(baseDir, 'claude-code-sessions');
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: PASS (no callers break — the param is optional).

- [ ] **Step 3: Commit**

```bash
git add src/telemetry/clients/claude-desktop/claude-desktop.paths.ts
git commit -m "refactor(telemetry): allow explicit baseDir in claude-desktop path helpers"
```

---

## Task 2: Thread `baseDir` through `discoverClaudeDesktopSessions`

**Files:**
- Modify: `src/telemetry/clients/claude-desktop/claude-desktop.discovery.ts:24-29,113-121`

`loadCompanionMetadata` and `discoverClaudeDesktopSessions` both resolve `localRoot`/`codeRoot` from the default base. Thread an optional `baseDir` so analytics can pass its own resolved dir; omitting it preserves current proxy behavior.

- [ ] **Step 1: Add `baseDir` to `loadCompanionMetadata`**

Change signature + resolution (lines 24-29):

```typescript
async function loadCompanionMetadata(
  metadataPath: string,
  baseDir?: string,
): Promise<DesktopMetadata | null> {
  const localRoot = getClaudeDesktopLocalSessionsRoot(baseDir);
  const codeRoot = getClaudeDesktopCodeSessionsRoot(baseDir);
  const companionPath = metadataPath.startsWith(localRoot)
    ? metadataPath.replace(localRoot, codeRoot)
    : metadataPath;
```

(When `baseDir` is `undefined`, the helper defaults apply — identical to today.)

- [ ] **Step 2: Add `baseDir` to `discoverClaudeDesktopSessions` and thread it**

Change signature + the two root calls + the companion call (lines 113-131):

```typescript
export async function discoverClaudeDesktopSessions(
  sinceMs: number,
  baseDir?: string,
): Promise<LocalTelemetryDiscoveredSession[]> {
  const localRoot = getClaudeDesktopLocalSessionsRoot(baseDir);
  const codeRoot = getClaudeDesktopCodeSessionsRoot(baseDir);
```

and inside the loop:

```typescript
      const companionMetadata = await loadCompanionMetadata(metadataPath, baseDir);
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS. Existing proxy caller (`connectors/desktop.ts`) still calls with only `sinceMs` — unchanged behavior.

- [ ] **Step 4: Commit**

```bash
git add src/telemetry/clients/claude-desktop/claude-desktop.discovery.ts
git commit -m "refactor(telemetry): thread optional baseDir through desktop discovery"
```

---

## Task 3: `resolveDesktopBaseDir` — dynamic deployment-mode base resolution

**Files:**
- Create: `src/cli/commands/analytics/desktop/desktop-base-dir.ts`
- Test: `src/cli/commands/analytics/desktop/__tests__/desktop-base-dir.test.ts`

The Claude Desktop data dir is suffixed by deployment mode (`Claude-3p`, possibly others). Resolve by scanning the platform app-support root for `Claude*` dirs and picking the one that actually holds session roots. Linux/unsupported → `null` (never throw).

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';

const fsMock = {
  existsSync: vi.fn(),
  readdirSync: vi.fn(),
  statSync: vi.fn(),
};
vi.mock('node:fs', () => fsMock);

describe('resolveDesktopBaseDir', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.resetModules();
  });

  it('returns null on unsupported platform (linux)', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const { resolveDesktopBaseDir } = await import('../desktop-base-dir.js');
    expect(resolveDesktopBaseDir()).toBeNull();
  });

  it('prefers Claude-3p when it contains session roots', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    fsMock.readdirSync.mockReturnValue([
      { name: 'Claude', isDirectory: () => true },
      { name: 'Claude-3p', isDirectory: () => true },
    ]);
    // session root exists only under Claude-3p
    fsMock.existsSync.mockImplementation((p: string) =>
      p.includes('Claude-3p') && (p.endsWith('local-agent-mode-sessions') || p.endsWith('claude-code-sessions')),
    );
    const { resolveDesktopBaseDir } = await import('../desktop-base-dir.js');
    const dir = resolveDesktopBaseDir();
    expect(dir).toMatch(/Claude-3p$/);
    expect(dir).toContain('Application Support');
  });

  it('falls back to default Claude-3p path when no candidate has session roots', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    fsMock.readdirSync.mockReturnValue([{ name: 'Claude', isDirectory: () => true }]);
    fsMock.existsSync.mockReturnValue(false);
    const { resolveDesktopBaseDir } = await import('../desktop-base-dir.js');
    expect(resolveDesktopBaseDir()).toMatch(/Claude-3p$/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cli/commands/analytics/desktop/__tests__/desktop-base-dir.test.ts`
Expected: FAIL — `Cannot find module '../desktop-base-dir.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `src/cli/commands/analytics/desktop/desktop-base-dir.ts`:

```typescript
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_SUFFIX = 'Claude-3p';
const SESSION_ROOT_NAMES = ['local-agent-mode-sessions', 'claude-code-sessions'] as const;

/** Platform app-support root that holds `Claude*` data dirs, or null when unsupported. */
function appSupportRoot(): string | null {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  }
  return null;
}

function hasSessionRoots(dir: string): boolean {
  return SESSION_ROOT_NAMES.some((name) => existsSync(join(dir, name)));
}

function mtime(dir: string): number {
  try {
    return statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Resolve the native Claude Desktop base dir. The dir is suffixed by the app's deployment mode
 * (e.g. `Claude-3p`), so scan the app-support root for `Claude*` dirs and pick the one that
 * actually contains session roots. Tiebreak: prefer `Claude-3p`, else most-recently-modified.
 * Returns the default `Claude-3p` path when nothing matches, and null on unsupported platforms.
 */
export function resolveDesktopBaseDir(): string | null {
  const root = appSupportRoot();
  if (!root) {
    return null;
  }
  const defaultDir = join(root, DEFAULT_SUFFIX);

  let candidates: string[];
  try {
    candidates = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('Claude'))
      .map((e) => join(root, e.name))
      .filter(hasSessionRoots);
  } catch {
    return defaultDir;
  }

  if (candidates.length === 0) {
    return defaultDir;
  }
  const preferred = candidates.find((d) => d.endsWith(DEFAULT_SUFFIX));
  if (preferred) {
    return preferred;
  }
  return candidates.sort((a, b) => mtime(b) - mtime(a))[0];
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/cli/commands/analytics/desktop/__tests__/desktop-base-dir.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/analytics/desktop/desktop-base-dir.ts src/cli/commands/analytics/desktop/__tests__/desktop-base-dir.test.ts
git commit -m "feat(analytics): resolve claude-desktop base dir by deployment-mode suffix"
```

---

## Task 4: `loadDesktopSessions` + `DesktopLoaderDeps`

**Files:**
- Create: `src/cli/commands/analytics/desktop/desktop-loader.ts`
- Test: `src/cli/commands/analytics/desktop/__tests__/desktop-loader.test.ts`

Discovers desktop sessions, synthesizes `RawSessionData` via the existing `synthesizeRawSession('claude-desktop', …)`, tags `native-external` when unmarked, includes archived, and never throws.

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect, vi } from 'vitest';
import type { LocalTelemetryDiscoveredSession } from '@/telemetry/runtime/types.js';
import type { DesktopLoaderDeps } from '../desktop-loader.js';
import { loadDesktopSessions } from '../desktop-loader.js';

function discovered(over: Partial<LocalTelemetryDiscoveredSession> = {}): LocalTelemetryDiscoveredSession {
  return {
    externalSessionId: 'local_abc',
    agentSessionId: 'sess-1',
    transcriptPath: '/base/local-agent-mode-sessions/w/s/local_abc/audit.jsonl',
    metadataPath: '/base/local-agent-mode-sessions/w/s/local_abc.json',
    workingDirectory: '/Users/me/proj',
    createdAt: 1_000,
    updatedAt: 2_000,
    model: 'claude-sonnet-4-6',
    isArchived: false,
    ...over,
  };
}

function deps(over: Partial<DesktopLoaderDeps> = {}): DesktopLoaderDeps {
  return {
    resolveBaseDir: () => '/base',
    discover: vi.fn(async () => [discovered()]),
    parse: vi.fn(async () => ({
      sessionId: 'sess-1',
      agentName: 'claude-desktop',
      messages: [{ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-4-6' } }],
      metrics: { tools: {} },
    } as never)),
    realPath: (p: string) => p,
    hasOwnershipMarker: () => false,
    ...over,
  };
}

describe('loadDesktopSessions', () => {
  it('returns [] when base dir is null (unsupported platform)', async () => {
    const out = await loadDesktopSessions(undefined, deps({ resolveBaseDir: () => null }));
    expect(out).toEqual([]);
  });

  it('tags unmarked desktop sessions as native-external', async () => {
    const out = await loadDesktopSessions(undefined, deps());
    expect(out).toHaveLength(1);
    expect(out[0].startEvent?.agentName).toBe('claude-desktop');
    expect(out[0].startEvent?.data.provider).toBe('native-external');
    expect(out[0].agentSessionFile).toBe(discovered().transcriptPath);
  });

  it('derives sinceMs from filter.fromDate (0 when absent)', async () => {
    const d = deps();
    await loadDesktopSessions({ fromDate: new Date(5_000) } as never, d);
    expect(d.discover).toHaveBeenCalledWith(5_000, '/base');
    await loadDesktopSessions(undefined, d);
    expect(d.discover).toHaveBeenCalledWith(0, '/base');
  });

  it('includes archived sessions', async () => {
    const d = deps({ discover: vi.fn(async () => [discovered({ isArchived: true })]) });
    const out = await loadDesktopSessions(undefined, d);
    expect(out).toHaveLength(1);
  });

  it('never throws — returns [] on discover failure', async () => {
    const d = deps({ discover: vi.fn(async () => { throw new Error('boom'); }) });
    await expect(loadDesktopSessions(undefined, d)).resolves.toEqual([]);
  });

  it('skips sessions that fail to parse', async () => {
    const d = deps({ parse: vi.fn(async () => null) });
    const out = await loadDesktopSessions(undefined, d);
    expect(out).toEqual([]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cli/commands/analytics/desktop/__tests__/desktop-loader.test.ts`
Expected: FAIL — `Cannot find module '../desktop-loader.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `src/cli/commands/analytics/desktop/desktop-loader.ts`:

```typescript
import type { RawSessionData } from '../data-loader.js';
import type { AnalyticsFilter } from '../types.js';
import type { ParsedSession } from '../../../../agents/core/session/BaseSessionAdapter.js';
import type { SessionDescriptor } from '../../../../agents/core/session/discovery-types.js';
import type { LocalTelemetryDiscoveredSession } from '../../../../telemetry/runtime/types.js';
import { discoverClaudeDesktopSessions } from '../../../../telemetry/clients/claude-desktop/claude-desktop.discovery.js';
import { parseClaudeDesktopSession } from '../../../../telemetry/clients/claude-desktop/claude-desktop.parser.js';
import { synthesizeRawSession } from '../native-loader.js';
import { resolveDesktopBaseDir } from './desktop-base-dir.js';
import { realpathSync } from 'node:fs';
import { openSync, readSync, closeSync } from 'node:fs';
import { logger } from '../../../../utils/logger.js';

/** Injected boundary so the loader is unit-testable without disk or the telemetry stack. */
export interface DesktopLoaderDeps {
  resolveBaseDir(): string | null;
  discover(sinceMs: number, baseDir: string): Promise<LocalTelemetryDiscoveredSession[]>;
  parse(discovered: LocalTelemetryDiscoveredSession, sessionId: string): Promise<ParsedSession | null>;
  realPath(p: string): string;
  hasOwnershipMarker(filePath: string): boolean;
}

function safeRealPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Bounded (4 KB / first 10 lines) scan for a codemie_session_start marker. */
function scanOwnershipMarker(filePath: string): boolean {
  try {
    const fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    let bytesRead: number;
    try {
      bytesRead = readSync(fd, buf, 0, 4096, 0);
    } finally {
      closeSync(fd);
    }
    return buf
      .subarray(0, bytesRead)
      .toString('utf-8')
      .split('\n')
      .slice(0, 10)
      .some((line) => {
        try {
          return (JSON.parse(line) as { type?: string }).type === 'codemie_session_start';
        } catch {
          return false;
        }
      });
  } catch {
    return false;
  }
}

export const realDesktopDeps: DesktopLoaderDeps = {
  resolveBaseDir: resolveDesktopBaseDir,
  discover: (sinceMs, baseDir) => discoverClaudeDesktopSessions(sinceMs, baseDir),
  async parse(discovered, sessionId) {
    try {
      return await parseClaudeDesktopSession(discovered, sessionId);
    } catch (e) {
      logger.debug('[desktop] parse failed:', e);
      return null;
    }
  },
  realPath: safeRealPath,
  hasOwnershipMarker: scanOwnershipMarker,
};

function toDescriptor(d: LocalTelemetryDiscoveredSession): SessionDescriptor {
  return {
    sessionId: d.agentSessionId,
    filePath: d.transcriptPath,
    projectPath: d.workingDirectory,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    agentName: 'claude-desktop',
  };
}

/**
 * Discover native Claude Desktop (Cowork + desktop-launched Claude Code) sessions and return
 * them as RawSessionData ready to merge with tracked + plain-native sessions. Archived sessions
 * are included. Unmarked sessions are tagged `native-external` (visible only with
 * --include-external). Never throws — returns [] on any failure or unsupported platform.
 */
export async function loadDesktopSessions(
  filter?: AnalyticsFilter,
  deps: DesktopLoaderDeps = realDesktopDeps,
): Promise<RawSessionData[]> {
  try {
    const baseDir = deps.resolveBaseDir();
    if (!baseDir) {
      return [];
    }
    const sinceMs = filter?.fromDate ? filter.fromDate.getTime() : 0;
    const discovered = await deps.discover(sinceMs, baseDir);

    const out: RawSessionData[] = [];
    for (const d of discovered) {
      const parsed = await deps.parse(d, d.agentSessionId);
      if (!parsed) {
        continue;
      }
      const raw = synthesizeRawSession('claude-desktop', toDescriptor(d), parsed);
      if (!deps.hasOwnershipMarker(d.transcriptPath) && raw.startEvent) {
        raw.startEvent.data.provider = 'native-external';
      }
      out.push(raw);
    }
    return out;
  } catch (e) {
    logger.debug('[desktop] loadDesktopSessions failed:', e);
    return [];
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/cli/commands/analytics/desktop/__tests__/desktop-loader.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/analytics/desktop/desktop-loader.ts src/cli/commands/analytics/desktop/__tests__/desktop-loader.test.ts
git commit -m "feat(analytics): add loadDesktopSessions for native claude-desktop discovery"
```

---

## Task 5: `dedupeDesktopAgainstNative` helper

**Files:**
- Modify: `src/cli/commands/analytics/native-loader.ts` (append exported helper after `loadNativeSessions`, ~line 524)
- Test: `src/cli/commands/analytics/__tests__/native-loader-dedupe.test.ts`

A desktop transcript resolved to `~/.claude/projects/<slug>/<cliSessionId>.jsonl` is the SAME file the plain-`claude` discovery finds → double count. Drop desktop sessions whose transcript realpath collides with a native session's `agentSessionFile`.

- [ ] **Step 1: Write the failing test**

```typescript
import { describe, it, expect } from 'vitest';
import type { RawSessionData } from '../data-loader.js';
import { dedupeDesktopAgainstNative } from '../native-loader.js';

function raw(sessionId: string, file: string): RawSessionData {
  return {
    sessionId,
    agentSessionFile: file,
    startEvent: {
      recordId: sessionId, type: 'session_start', timestamp: 0,
      codeMieSessionId: sessionId, agentName: 'claude', syncStatus: 'synced',
      data: { provider: 'native', workingDirectory: '/x', startTime: 0 },
    },
    endEvent: {
      recordId: `${sessionId}-end`, type: 'session_end', timestamp: 0,
      codeMieSessionId: sessionId, agentName: 'claude', syncStatus: 'synced',
      data: { endTime: 0, duration: 0, totalTurns: 1 },
    },
    deltas: [],
  };
}

describe('dedupeDesktopAgainstNative', () => {
  const realPath = (p: string) => p;

  it('drops desktop sessions colliding by realpath with a native session', () => {
    const natives = [raw('n1', '/home/.claude/projects/proj/abc.jsonl')];
    const desktop = [
      raw('d1', '/home/.claude/projects/proj/abc.jsonl'), // same file → drop
      raw('d2', '/base/local-agent-mode-sessions/w/s/local_x/audit.jsonl'), // keep
    ];
    const out = dedupeDesktopAgainstNative(natives, desktop, realPath);
    expect(out.map((s) => s.sessionId)).toEqual(['d2']);
  });

  it('keeps all desktop sessions when no collision', () => {
    const natives = [raw('n1', '/a.jsonl')];
    const desktop = [raw('d1', '/b/audit.jsonl')];
    expect(dedupeDesktopAgainstNative(natives, desktop, realPath)).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cli/commands/analytics/__tests__/native-loader-dedupe.test.ts`
Expected: FAIL — `dedupeDesktopAgainstNative` is not exported.

- [ ] **Step 3: Write minimal implementation**

Append to `src/cli/commands/analytics/native-loader.ts`:

```typescript
/**
 * Drop desktop sessions whose transcript real-path collides with a plain-native session's
 * agentSessionFile. Desktop discovery can resolve a transcript to the same
 * ~/.claude/projects/<slug>/<cliSessionId>.jsonl the plain `claude` discovery finds; without this
 * they would be counted twice. audit.jsonl transcripts never collide.
 */
export function dedupeDesktopAgainstNative(
  natives: RawSessionData[],
  desktop: RawSessionData[],
  realPath: (p: string) => string,
): RawSessionData[] {
  const nativePaths = new Set(
    natives
      .map((s) => s.agentSessionFile)
      .filter((f): f is string => !!f)
      .map(realPath),
  );
  return desktop.filter(
    (s) => !s.agentSessionFile || !nativePaths.has(realPath(s.agentSessionFile)),
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/cli/commands/analytics/__tests__/native-loader-dedupe.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/analytics/native-loader.ts src/cli/commands/analytics/__tests__/native-loader-dedupe.test.ts
git commit -m "feat(analytics): add dedupeDesktopAgainstNative realpath helper"
```

---

## Task 6: Wire desktop sessions into `sessions-source`

**Files:**
- Modify: `src/cli/commands/analytics/sources/sessions-source.ts:17-27`
- Test: `src/cli/commands/analytics/sources/__tests__/sessions-source.test.ts` (extend)

Load desktop sessions, dedup vs native, apply the same `sessionMatchesFilter` + `includeExternal` gate.

- [ ] **Step 1: Write the failing test**

Add to the existing `sessions-source.test.ts` (mock the new module + native module). If the file does not yet mock these, add:

```typescript
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../native-loader.js', () => ({
  loadNativeSessions: vi.fn(async () => []),
  dedupeDesktopAgainstNative: vi.fn((_n, d) => d),
}));
vi.mock('../../desktop/desktop-loader.js', () => ({
  loadDesktopSessions: vi.fn(async () => [
    {
      sessionId: 'd1',
      agentSessionFile: '/base/audit.jsonl',
      startEvent: {
        recordId: 'd1', type: 'session_start', timestamp: 1,
        codeMieSessionId: 'd1', agentName: 'claude-desktop', syncStatus: 'synced',
        data: { provider: 'native-external', workingDirectory: '/x', startTime: 1 },
      },
      endEvent: {
        recordId: 'd1-end', type: 'session_end', timestamp: 2,
        codeMieSessionId: 'd1', agentName: 'claude-desktop', syncStatus: 'synced',
        data: { endTime: 2, duration: 1, totalTurns: 1 },
      },
      deltas: [],
    },
  ]),
}));

describe('SessionsSource desktop merge', () => {
  beforeEach(() => vi.clearAllMocks());

  it('excludes native-external desktop sessions without --include-external', async () => {
    const { SessionsSource } = await import('../sessions-source.js');
    const res = await new SessionsSource().load({ filter: {}, includeExternal: false } as never);
    expect(res.rawSessions.some((s) => s.sessionId === 'd1')).toBe(false);
  });

  it('includes desktop sessions with --include-external', async () => {
    const { SessionsSource } = await import('../sessions-source.js');
    const res = await new SessionsSource().load({ filter: {}, includeExternal: true } as never);
    expect(res.rawSessions.some((s) => s.sessionId === 'd1')).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/cli/commands/analytics/sources/__tests__/sessions-source.test.ts`
Expected: FAIL — desktop sessions not loaded/merged yet.

- [ ] **Step 3: Write minimal implementation**

Replace the native-discovery block (lines 17-27) in `sessions-source.ts`:

```typescript
    if (opts.scanNative !== false) {
      try {
        const { loadNativeSessions, dedupeDesktopAgainstNative } = await import('../native-loader.js');
        const { loadDesktopSessions } = await import('../desktop/desktop-loader.js');
        const { realpathSync } = await import('node:fs');
        const realPath = (p: string): string => {
          try {
            return realpathSync(p);
          } catch {
            return p;
          }
        };

        const allNatives = await loadNativeSessions(opts.filter);
        const desktop = dedupeDesktopAgainstNative(
          allNatives,
          await loadDesktopSessions(opts.filter),
          realPath,
        );

        const merged = [...allNatives, ...desktop]
          .filter((s) => loader.sessionMatchesFilter(s, opts.filter))
          .filter((s) => opts.includeExternal || s.startEvent?.data.provider !== 'native-external');
        rawSessions.push(...merged);
      } catch (error) {
        logger.debug('Native session discovery failed (continuing with tracked sessions):', error);
      }
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/cli/commands/analytics/sources/__tests__/sessions-source.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/cli/commands/analytics/sources/sessions-source.ts src/cli/commands/analytics/sources/__tests__/sessions-source.test.ts
git commit -m "feat(analytics): surface native claude-desktop sessions in report"
```

---

## Task 7: Full quality gates

**Files:** none (verification only)

- [ ] **Step 1: Typecheck + lint + affected tests**

Run: `npm run typecheck && npm run lint && npx vitest run src/cli/commands/analytics src/telemetry/clients/claude-desktop`
Expected: PASS, zero lint warnings.

- [ ] **Step 2: Manual smoke (macOS with a running Claude Desktop app)**

Run: `node bin/codemie.js analytics --report --include-external --last 30`
Expected: report includes `claude-desktop` sessions (Cowork). Without `--include-external` they are absent.

- [ ] **Step 3: Commit any fixups**

```bash
git add -A
git commit -m "chore(analytics): quality-gate fixups for claude-desktop discovery"
```

---

## Self-Review Notes

- **Spec coverage:** resolver (Task 3), loader + sinceMs + native-external + archived + no-throw (Task 4), dedup (Task 5), merge + include-external gate (Task 6), optional baseDir without proxy behavior change (Tasks 1-2). Chat out-of-scope requires no task. All spec sections mapped.
- **Type consistency:** `loadDesktopSessions`, `DesktopLoaderDeps`, `resolveDesktopBaseDir`, `dedupeDesktopAgainstNative`, `synthesizeRawSession('claude-desktop', …)` names used consistently across tasks. `parseClaudeDesktopSession(discovered, sessionId)` matches the real signature (whole `LocalTelemetryDiscoveredSession`, not a descriptor). `discoverClaudeDesktopSessions(sinceMs, baseDir?)` matches Task 2.
- **No placeholders:** every code/test step shows full content.
