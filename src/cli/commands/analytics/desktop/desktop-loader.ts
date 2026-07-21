import type { RawSessionData } from '../data-loader.js';
import type { AnalyticsFilter } from '../types.js';
import type { ParsedSession } from '../../../../agents/core/session/BaseSessionAdapter.js';
import type { SessionDescriptor } from '../../../../agents/core/session/discovery-types.js';
import type { LocalTelemetryDiscoveredSession } from '../../../../telemetry/runtime/types.js';
import { discoverClaudeDesktopSessions } from '../../../../telemetry/clients/claude-desktop/claude-desktop.discovery.js';
import { parseClaudeDesktopSession } from '../../../../telemetry/clients/claude-desktop/claude-desktop.parser.js';
import { synthesizeRawSession } from '../native-loader.js';
import { resolveDesktopBaseDir } from './desktop-base-dir.js';
import { realpathSync, openSync, readSync, closeSync } from 'node:fs';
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
