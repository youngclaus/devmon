import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, existsSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.env.DEVMON_HOME = mkdtempSync(join(tmpdir(), 'devmon-test-')); // never the real one
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), at = (...p) => join(ROOT, ...p), require = createRequire(import.meta.url);
const text = (...p) => readFileSync(at(...p), 'utf8');
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const gifts = require('../skill/extension/media/gifts.js'), updates = require('../skill/extension/media/update.js');
const design = await import('../skill/scripts/lib/design.mjs');
const examples = readdirSync(at('examples')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(text('examples', f)));
const temp = (n) => mkdtempSync(join(tmpdir(), `devmon-${n}-`));

test('every script parses', () => {
  for (const f of walk(at('skill')).filter((x) => /\.m?js$/.test(x) && !x.endsWith('panel.js'))) execFileSync(process.execPath, ['--check', f]);
});

test('/devmon help lists every command', () => {
  const src = text('skill', 'scripts', 'devmon.mjs'), body = src.slice(src.indexOf('const commands = {'), src.indexOf('const terminal = {'));
  const help = execFileSync(process.execPath, [at('skill', 'scripts', 'devmon.mjs'), 'help'], { encoding: 'utf8' });
  const listed = new Set([...help.matchAll(/^ {4}\/devmon ([a-z |]+)/gm)].flatMap((m) => m[1].match(/[a-z]+/g)));
  const names = [...body.matchAll(/^ {2}(?:async )?([a-z]+)\(\) \{/gm)].map((m) => m[1]);
  assert.ok(names.length > 20);
  assert.deepEqual(names.filter((n) => n !== 'list' && !listed.has(n)), []);
});

test('the example devmons are valid, and follow the art rules', () => {
  assert.ok(examples.length >= 2);
  for (const c of examples) {
    assert.equal(gifts.check(c).name, c.name);
    for (const f of c.forms) assert.deepEqual(design.validate({ type: f.type, name: c.name, grid: f.grid, signatureMove: null }, { size: f.grid.length, takenNames: [] }).filter((e) => !/move/i.test(e)), [], `${c.name}, ${f.type}`);
  }
});

test('a devmon file with anything odd in it is refused, and extras are dropped', () => {
  const ok = examples[0], bad = (x) => assert.throws(() => gifts.check({ ...ok, ...x }));
  bad({ id: '../../state' }); bad({ id: 'active' }); bad({ id: ['a'] }); bad({ name: '<b>x</b>' }); bad({ name: 'x'.repeat(21) }); bad({ tint: 'red' }); bad({ tint: null }); bad({ forms: ok.forms.slice(1) }); bad({ move: null });
  bad({ trait: 'a\nb' }); bad({ forms: ok.forms.map((f) => ({ ...f, grid: f.grid.map((r) => r.replace('b', 'z')) })) });
  for (const x of [null, 'x', [], {}]) assert.throws(() => gifts.check(x), /devmon file/);
  assert.equal(gifts.check({ ...ok, extra: 1 }).extra, undefined);
});

test('adding a file twice keeps the progress', () => {
  const data = temp('add'), file = at('examples', 'Drizzlehop.devmon.json'); assert.equal(gifts.addFile(file, data).had, false);
  writeFileSync(join(data, 'gifts', 'drizzlehop.json'), '{"days":{}}'); assert.equal(gifts.addFile(file, data).had, true);
  assert.equal(readFileSync(join(data, 'gifts', 'drizzlehop.json'), 'utf8'), '{"days":{}}');
  const huge = join(data, 'x.json'); writeFileSync(huge, ' '.repeat(200001)); assert.throws(() => gifts.addFile(huge, data), /too big/);
});

// The installer against a pretend VS Code, with a home folder of its own.
const linux = { skip: process.platform !== 'linux' && 'the pretend editor is a shell script' };
function computer() {
  const home = temp('home'), bin = join(home, 'bin'), list = join(home, 'list'); mkdirSync(bin); mkdirSync(join(home, 'Downloads')); writeFileSync(list, '');
  writeFileSync(join(bin, 'code'), `#!/bin/sh\ncase "$*" in *--uninstall-extension*) : > "${list}";; *--install-extension*) echo devmon-local.devmon > "${list}";; *--list-extensions*) cat "${list}";; esac\n`, { mode: 0o755 });
  execFileSync(process.execPath, [at('build.mjs')]); updates.unzip(readFileSync(at('dist', 'devmon.zip')), join(home, 'Downloads'));
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, DEVMON_HOME: join(home, '.devmon'), DEVMON_TEST_EDITOR: join(bin, 'code') };
  const run = (...a) => { try { return execFileSync(process.execPath, [join(home, 'Downloads', 'devmon', 'install.mjs'), '--only', 'VS Code', ...a], { env, encoding: 'utf8', cwd: home }); } catch (e) { return `${e.stdout}exit ${e.status}`; } };
  return { home, run, creatures: () => { try { return readdirSync(join(home, '.devmon', 'gifts')).filter((f) => f.endsWith('.creature')); } catch { return []; } }, gift: (as = 'Drizzlehop.devmon.json') => copyFileSync(at('examples', 'Drizzlehop.devmon.json'), join(home, 'Downloads', as)) };
}
test('installing: with nothing to add, it says how to get a first devmon', linux, () => {
  const c = computer(), said = c.run(); assert.match(said, /INSTALLED: VS Code/); assert.match(said, /NO DEVMON YET/); assert.deepEqual(c.creatures(), []);
});
test('installing: a devmon file in Downloads is added once, but never by an update', linux, () => {
  const c = computer(); c.gift(); c.gift('Drizzlehop.devmon (1).json');
  assert.match(c.run('--dry-run'), /WOULD ADD: Drizzlehop/); assert.deepEqual(c.creatures(), []);
  assert.doesNotMatch(c.run('--update'), /ADDED/); assert.deepEqual(c.creatures(), []);
  const said = c.run(); assert.equal(said.match(/ADDED: Drizzlehop/g).length, 1); assert.doesNotMatch(said, /NO DEVMON YET/); assert.deepEqual(c.creatures(), ['drizzlehop.creature']);
});
test('installing: --skill adds the skill, updates leave edited files alone, and a broken file is skipped', linux, () => {
  const c = computer(), skill = join(c.home, '.claude', 'skills', 'devmon'); writeFileSync(join(c.home, 'Downloads', 'Bad.devmon.json'), '{}');
  const said = c.run('--skill'); assert.match(said, /ADDING THE SKILL/); assert.match(said, /SKIPPED: .*Bad/); assert.match(said, /devmon setup/); assert.ok(existsSync(join(skill, 'SKILL.md')));
  assert.match(c.run('--update'), /FOUND THE SKILL[^]*INSTALLED: VS Code/);
  writeFileSync(join(skill, 'SKILL.md'), 'mine'); assert.match(c.run('--update'), /STOPPED, nothing was changed.*SKILL\.md[^]*exit 3/); assert.equal(readFileSync(join(skill, 'SKILL.md'), 'utf8'), 'mine');
  assert.match(c.run('--uninstall'), /devmon uninstall[^]*exit 3/);
});

test('the art rules reject a flat blob', () => {
  const blob = ['.'.repeat(16), '.'.repeat(16), `..${'o'.repeat(12)}..`, ...Array.from({ length: 9 }, (_, i) => (i === 3 ? '..obbebbbbebbo..'.slice(0, 16) : `..o${'b'.repeat(10)}o..`)), `..${'o'.repeat(12)}..`, '.'.repeat(16), '.'.repeat(16), '.'.repeat(16)];
  blob[6] = '..obbebbbbebbo..'; const errs = design.validate({ type: 'x', name: 'Xx', grid: blob, signatureMove: null }, { size: 16, takenNames: [] });
  assert.ok(errs.some((e) => e.startsWith('too flat')), errs.join('; '));
});

test('levels: gaps over 5 minutes and repeated commits do not count, and 300 XP a day is the most', () => {
  const s = gifts.fresh(0), t = new Date(2026, 0, 5, 10).getTime(), W = { hp: 1, atk: 1, df: 1, spd: 1 };
  gifts.record(s, { at: t, lines: 10 }); gifts.record(s, { at: t + 240000 }); gifts.record(s, { at: t + 840000 });
  assert.ok(Math.abs(s.days['2026-01-05'].min - 4) < 1e-9);
  gifts.record(s, { at: t + 900000, commit: 'a' }); gifts.record(s, { at: t + 900000, commit: 'a' }); assert.equal(s.days['2026-01-05'].commits, 1);
  const big = gifts.fresh(0); big.days = { '2026-01-05': { min: 900, lines: 9000, commits: 50 } }; const r = gifts.compute(big, W);
  let xp = r.into; for (let l = 1; l < r.level; l++) xp += gifts.xpToNext(l); assert.ok(Math.abs(xp - 300) <= 1, `${xp}`);
});

test('versions compare as numbers', () => {
  assert.ok(updates.newer('0.10.0', '0.9.9')); assert.ok(updates.newer('v1.0.0', '0.99.0'));
  assert.ok(!updates.newer('0.8.0', '0.8.0')); assert.ok(!updates.newer('0.7.9', '0.8.0'));
});

test('the build: the right version, and nobody\'s devmon in it', () => {
  execFileSync(process.execPath, [at('build.mjs'), '--version', '9.8.7', '--repo', 'someone/devmon']);
  const dir = temp('zip'), top = join(dir, 'devmon'), ext = join(dir, 'ext'); updates.unzip(readFileSync(at('dist', 'devmon.zip')), dir); updates.unzip(readFileSync(join(top, 'devmon.vsix')), ext);
  assert.deepEqual(readdirSync(top).sort(), ['INSTALL.md', 'devmon.vsix', 'install.mjs', 'known.json', 'skill']);
  assert.deepEqual(walk(dir).filter((f) => /gift-|\.devmon|creature/.test(f)), []);
  assert.equal(JSON.parse(readFileSync(join(ext, 'extension', 'package.json'))).version, '9.8.7');
  assert.deepEqual(JSON.parse(readFileSync(join(top, 'skill', 'extension', 'media', 'release.json'))), { version: '9.8.7', repo: 'someone/devmon' });
});

test('nothing personal or secret is in the repo', () => {
  for (const f of walk(ROOT).filter((x) => !/[\\/](\.git|dist|node_modules|\.devmon-dev)[\\/]/.test(x) && !x.endsWith('.test.mjs')))
    assert.doesNotMatch(readFileSync(f, 'utf8'), /\/Users\/[a-z]|gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]{20}|xox[abp]-|BEGIN [A-Z ]*PRIVATE KEY/, f);
});
