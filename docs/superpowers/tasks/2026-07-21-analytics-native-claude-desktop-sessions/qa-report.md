# QA Gate Report — analytics-native-claude-desktop-sessions

**Branch**: fix/analytics-report-native-sessions
**Runner**: npm (guide-first: `.ai-run/guides/quality-gates.md`)
**Started**: 2026-07-21T09:26Z
**Scope**: affected
**Status**: BLOCKED (pre-existing lint only — see note)

## Gates

| Gate | Status | Command | Notes |
|------|--------|---------|-------|
| license-check | SKIPPED | `npm run license-check` | Environmental: `EACCES` on `~/.npm/_cacache` (root-owned files). Could not execute; not caused by this diff. |
| lint | FAIL | `npm run lint` | 64 errors, 0 warnings — ALL in untouched root `.mjs/.cjs` scripts (`compare-codex-conversations.mjs`, `statusline.mjs`, `postinstall.mjs`, `skills-sh-egress-guard.cjs`, `prepare-install-artifacts.mjs`). PRE-EXISTING, outside this change. `npx eslint` on the 5 touched `.ts` files → **No issues found**. |
| typecheck | PASS | `npm run typecheck` | `tsc --noEmit` — no diagnostics. |
| build | PASS | `npm run build` | `tsc && tsc-alias && copy-plugin` succeeded; analytics report assets copied. |
| unit (affected) | PASS | `npx vitest run <affected>` | 47 passed / 0 failed across desktop-base-dir, desktop-loader, native-loader-dedupe, sessions-source, usage-readers. |
| integration | N/A | `npm run test:integration` | scope=affected; no integration coverage impacted by analytics native-discovery change. |
| ui | N/A | (none) | No UI surface changed (analytics TS only; no `.tsx/.jsx/.css/.html`). |

## Failure detail

`npm run lint` non-zero:
```
ESLint: 64 errors, 0 warnings in 5 files
Top rules: no-undef (63x), no-empty (1x)
Top files: compare-codex-conversations.mjs, statusline.mjs, postinstall.mjs,
           skills-sh-egress-guard.cjs, prepare-install-artifacts.mjs
```
All 5 files are pre-existing repository scripts NOT touched by this change
(`git diff --name-only` shows only analytics `.ts` + test `.ts` files). Linting
the touched files in isolation is clean.

## Drift signal

no — type signatures and method names match the approved spec/plan; the diff
adds `resolveDesktopBaseDir`, `loadDesktopSessions`, `DesktopLoaderDeps`,
`dedupeDesktopAgainstNative`, and backward-compatible optional `baseDir` params
exactly as specified.
