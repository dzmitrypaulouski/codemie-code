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
  } as never;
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
