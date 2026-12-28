#!/usr/bin/env node
// Claude Code status line. Shows the active devmon; keeps the user's previous status line in front if they had one.
import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { P } from './lib/paths.mjs';
import { readJSON } from './lib/store.mjs';
import { statusText } from './lib/line.mjs';

let raw = '';
try { raw = readFileSync(0, 'utf8'); } catch {}
let input = {};
try { input = JSON.parse(raw || '{}'); } catch {}
const cwd = input.workspace?.current_dir || input.cwd || process.cwd();
const prevCmd = readJSON(P.install, {})?.prevStatusLine?.command;
let prev = '';
if (prevCmd) { try { prev = execSync(prevCmd, { input: raw, encoding: 'utf8', timeout: 2000, stdio: ['pipe', 'pipe', 'ignore'] }).split('\n')[0].trimEnd(); } catch {} }
let ours = '';
try { ours = statusText(readJSON(P.state), cwd, true, existsSync(P.paused)); } catch {}
process.stdout.write([prev, ours].filter(Boolean).join('  ') + '\n');
