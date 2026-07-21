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
