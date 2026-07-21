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
