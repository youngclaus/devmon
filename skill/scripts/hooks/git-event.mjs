#!/usr/bin/env node
// Runs in the background after each commit: logs files and line counts (no messages, no code).
import { execFileSync } from 'node:child_process';
import { logEvent } from '../lib/store.mjs';

const SKIP = /(^|\/)(node_modules|dist|build|out|\.next|vendor|coverage)\/|\.min\.\w+$|\.map$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$/;
try {
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const repo = git('rev-parse', '--show-toplevel').trim();
  const [head, ...rows] = git('log', '-1', '--numstat', '--format=%H').trim().split('\n');
  let files = 0, added = 0, removed = 0, skipped = 0;
  for (const r of rows.filter(Boolean)) {
    const [a, d, f] = r.split('\t');
    if (SKIP.test(f) || a === '-') { skipped++; continue; } // generated, lockfile or binary
    files++; added += +a; removed += +d;
  }
  logEvent({ src: 'git', kind: 'commit', repo, commit: head, files, added, removed, skipped });
} catch {}
