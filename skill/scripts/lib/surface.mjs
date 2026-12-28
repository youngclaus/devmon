// Which surface a command runs from, and that surface's theme colours (captured once into a new egg's tint).
import { join } from 'node:path';
import { HOME, P } from './paths.mjs';
import { readJSON } from './store.mjs';

export const CLAUDE_ORANGE = '#d97757';
export const SURFACE_LABEL = { 'claude-code': 'Claude Code', vscode: 'VS Code', cursor: 'Cursor' };

// Claude Code inside an editor's integrated terminal counts as that editor; otherwise it's Claude Code itself.
export function currentSurface(env = process.env) {
  const inEditor = env.TERM_PROGRAM === 'vscode' || env.VSCODE_GIT_IPC_HANDLE || env.VSCODE_INJECTION;
  if (!inEditor) return 'claude-code';
  const hints = [env.__CFBundleIdentifier, env.VSCODE_GIT_ASKPASS_NODE, env.VSCODE_GIT_ASKPASS_MAIN, env.TERM_PROGRAM_VERSION].join(' ').toLowerCase();
  return env.CURSOR_TRACE_ID || hints.includes('cursor') || hints.includes('todesktop') ? 'cursor' : 'vscode';
}

// Built-in themes are dark/light variants on Claude's orange; custom themes may set their own "claude" colour.
export function claudeTheme() {
  const name = readJSON(P.claudeSettings, {})?.theme ?? readJSON(join(HOME, '.claude.json'), {})?.theme ?? 'dark';
  let base = String(name), accent = CLAUDE_ORANGE;
  const custom = /^custom:(.+)$/.exec(base);
  if (custom) {
    const t = readJSON(join(HOME, '.claude', 'themes', `${custom[1]}.json`), {});
    base = String(t.base ?? 'dark');
    accent = t.overrides?.claude ?? t.claude ?? t.colors?.claude ?? accent;
  }
  return { theme: String(name), kind: /light/i.test(base) ? 'light' : 'dark', accent };
}

// Editors report their colours to ~/.devmon/surfaces.json (the extension does this).
export const editorThemes = () => readJSON(P.surfaces, {});

export function captureTint(surface = currentSurface()) {
  const capturedAt = new Date().toISOString();
  if (surface === 'claude-code') return { surface, ...claudeTheme(), capturedAt };
  const t = editorThemes()[surface];
  return t?.accent ? { surface, theme: t.theme, kind: t.kind, accent: t.accent, capturedAt }
    : { surface, pending: true }; // filled in once that editor first reports its theme
}

// Fill pending tints from the first theme report after creation. Returns true if anything changed.
export function resolvePendingTints(state) {
  let changed = false, themes = null;
  for (const d of state?.devmons ?? []) {
    if (!d.tint?.pending) continue;
    themes ??= editorThemes();
    const t = themes[d.tint.surface];
    if (t?.accent) { d.tint = { surface: d.tint.surface, theme: t.theme, kind: t.kind, accent: t.accent, capturedAt: t.updatedAt }; changed = true; }
  }
  return changed;
}
