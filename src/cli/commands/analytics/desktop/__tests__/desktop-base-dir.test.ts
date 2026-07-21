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
