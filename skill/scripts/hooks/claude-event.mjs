#!/usr/bin/env node
// Claude Code hook handler: logs session and edit activity. Never prints, never fails.
import { logEvent, readJSON, writeJSON } from '../lib/store.mjs';
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { P } from '../lib/paths.mjs';

// devmon's own background design calls run Claude Code too; they must never count as the user's activity.
if (process.env.DEVMON_DISABLE) process.exit(0);

// Token counts from the session transcript, read incrementally: only lines added since the last read (counts only,
// never content). Input + output; cache reads are excluded. A response can span several lines that repeat its usage,
// so each message id is counted once.
function newTokens(file) {
  const all = readJSON(P.transcripts, {}), mark = all[file] || { offset: 0, ids: [] };
  let fd; try { fd = openSync(file, 'r'); } catch { return 0; }
  try {
    const size = fstatSync(fd).size;
    if (size < mark.offset) { mark.offset = 0; mark.ids = []; } // transcript was rewritten
    if (size === mark.offset) return 0;
    const buf = Buffer.alloc(size - mark.offset);
    readSync(fd, buf, 0, buf.length, mark.offset);
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) return 0;
    let tokens = 0; const seen = new Set(mark.ids);
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      try {
        const m = JSON.parse(line)?.message;
        if (!m?.usage || (m.id && seen.has(m.id))) continue;
        if (m.id) seen.add(m.id);
        tokens += (m.usage.input_tokens || 0) + (m.usage.output_tokens || 0);
      } catch {}
    }
    all[file] = { offset: mark.offset + end + 1, ids: [...seen].slice(-200) };
    const keys = Object.keys(all); if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete all[k];
    writeJSON(P.transcripts, all);
    return tokens;
  } finally { closeSync(fd); }
}

const lines = (s) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  try {
    const h = JSON.parse(raw || '{}');
    const e = { src: 'claude-code', kind: h.hook_event_name || 'unknown', session: h.session_id, cwd: h.cwd };
    if (e.kind === 'PostToolUse') {
      const i = h.tool_input || {};
      e.tool = h.tool_name;
      e.file = i.file_path || i.notebook_path || null;
      if (h.tool_name === 'Write') { e.added = lines(i.content); e.removed = 0; }
      else if (h.tool_name === 'Edit') { e.added = lines(i.new_string); e.removed = lines(i.old_string); }
      else if (h.tool_name === 'MultiEdit') {
        e.added = (i.edits || []).reduce((s, x) => s + lines(x.new_string), 0);
        e.removed = (i.edits || []).reduce((s, x) => s + lines(x.old_string), 0);
      }
    }
    logEvent(e);
    if ((e.kind === 'Stop' || e.kind === 'SessionEnd') && h.transcript_path) {
      const tokens = newTokens(h.transcript_path);
      if (tokens > 0) logEvent({ src: 'claude-code', kind: 'tokens', session: h.session_id, cwd: h.cwd, tokens });
    }
  } catch {}
  process.exit(0);
});
setTimeout(() => process.exit(0), 3000).unref(); // never hold Claude Code up
