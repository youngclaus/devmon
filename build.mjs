#!/usr/bin/env node
// Builds everything people download, into dist/. No dependencies.
//   node build.mjs                 a development build (never checks for updates)
//   node build.mjs --dev         the same, and puts an example devmon in .devmon-dev/ (what F5 uses)
//   node build.mjs --version 1.2.0 --repo owner/devmon    a release build (the release workflow does this)
// dist/
//   devmon.zip     the extension, the /devmon skill and the installer; also what "Update" uses for people with the skill
//   devmon.vsix    just the extension; what "Update" uses for everyone else
//   extension/     the extension unpacked, for running it from this repo (see CONTRIBUTING.md)
import { readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { zip, packVsix } from './skill/scripts/lib/ide.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url)), at = (...p) => join(ROOT, ...p), arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const read = (f) => readFileSync(at(...f.split('/')));
const walk = (dir, sub = '') => readdirSync(join(dir, sub), { withFileTypes: true }).filter((e) => e.name !== '.DS_Store').flatMap((e) => (e.isDirectory() ? walk(dir, `${sub}${e.name}/`) : [`${sub}${e.name}`])).sort();

const base = JSON.parse(read('skill/extension/package.json')), version = arg('--version') || base.version, repo = arg('--repo');
if (!/^\d+\.\d+\.\d+$/.test(version)) { console.error(`"${version}" isn't a version like 1.2.0.`); process.exit(1); }
const release = repo ? Buffer.from(JSON.stringify({ version, repo, ...(arg('--api') ? { api: arg('--api'), wait: 1000 } : {}) })) : null; // --api is for testing the updater
const pkg = Buffer.from(JSON.stringify({ ...base, version }, null, 2) + '\n');

// the skill's files, with this build's version in them
const skill = walk(at('skill')).map((f) => ({ name: f, data: f === 'extension/package.json' ? pkg : read(`skill/${f}`) }));
if (release) skill.push({ name: 'extension/media/release.json', data: release });
const extension = [...skill.filter((f) => f.name.startsWith('extension/')), { name: 'extension/media/art.mjs', data: read('skill/scripts/lib/art.mjs') }]; // one source for the art
const vsix = packVsix({ ...base, version }, extension);

rmSync(at('dist'), { recursive: true, force: true }); mkdirSync(at('dist'), { recursive: true });
const out = (name, data) => { mkdirSync(dirname(at('dist', name)), { recursive: true }); writeFileSync(at('dist', name), data); };
out('devmon.vsix', vsix); for (const f of extension) out(f.name, f.data);
out('devmon.zip', zip([{ name: 'devmon.vsix', data: vsix }, ...['install.mjs', 'known.json', 'INSTALL.md'].map((f) => ({ name: f, data: read(`install/${f}`) })), ...skill.map((f) => ({ name: `skill/${f.name}`, data: f.data }))].map((f) => ({ name: `devmon/${f.name}`, data: f.data }))));
console.log(`devmon ${version}${repo ? ` for ${repo}` : ' (development build)'}: dist/devmon.zip, dist/devmon.vsix`);
if (process.argv.includes('--dev')) createRequire(import.meta.url)('./skill/extension/media/gifts.js').addFile(at('examples', 'Drizzlehop.devmon.json'), at('.devmon-dev'));
