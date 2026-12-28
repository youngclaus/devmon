import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, existsSync, rmSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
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

const W = { hp: 1, atk: 1, df: 1, spd: 1 }, total = (r) => { let xp = r.into; for (let l = 1; l < r.level; l++) xp += gifts.xpToNext(l); return xp; };
test('levels: gaps over 5 minutes do not count, other projects do, and 300 XP a day is the most', () => {
  const s = gifts.fresh(0), t = new Date(2026, 0, 5, 10).getTime(), at = (m, space) => gifts.record(s, { at: t + m * 60000, space });
  at(0, 'a'); at(0, 'a'); at(4, 'a'); at(14, 'a'); at(15, 'b'); assert.equal(s.days['2026-01-05'].min, 7); assert.equal(total(gifts.compute(s, W)), 12); // 7 minutes, and 5 for a second project
  for (let m = 16; m <= 20; m++) at(m, 'b'); assert.equal(total(gifts.compute(s, W)), 27); // 12 minutes, 5, and 10 for an active day
  const big = gifts.fresh(0); big.days = { '2026-01-05': { min: 900 } }; assert.ok(Math.abs(total(gifts.compute(big, W)) - 300) <= 1);
});

test('the first devmon is the starter: a real one, that earns what a starter egg does', () => {
  const data = temp('starter'), D = (...p) => join(data, ...p), json = (...p) => JSON.parse(readFileSync(D(...p), 'utf8')), add = (n) => gifts.addFile(at('examples', `${n}.devmon.json`), data);
  add('Drizzlehop'); add('Elephantea'); assert.equal(json('gifts', 'drizzlehop.json').starter, true); assert.equal(json('gifts', 'elephantea.json').starter, false);

  // Three made-up days of activity, next to a starter egg from the same moment. Before that, the editor counted four days itself.
  const from = new Date(Date.now() - 3 * 86400000); from.setHours(9, 0, 0, 0); const iso = (m) => new Date(+from + m * 60000).toISOString(), events = [], early = [5, 4, 3, 2].map((n) => gifts.dayOf(+from - n * 86400000));
  for (let m = 0; m < 3 * 1440 - 720; m++) {
    const h = (m / 60) % 24; events.push({ t: iso(m), src: 'agent', kind: 'tick' });
    if (h < 3 || (h > 4 && h < 6)) events.push({ t: iso(m), src: 'claude-code', kind: 'PostToolUse', cwd: '/w/a', added: 50 });
    if (h > 7 && h < 7.4) events.push({ t: iso(m), src: 'git', kind: 'commit', repo: '/w/b' });
  }
  const log = D('events', `${iso(0).slice(0, 7)}.jsonl`); mkdirSync(D('events')); writeFileSync(log, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(D('gifts', 'drizzlehop.json'), JSON.stringify({ v: 2, starter: true, startedAt: iso(-5 * 1440), days: Object.fromEntries(early.map((day) => [day, { min: 300, spaces: ['a', 'b'] }])), lastAt: 0, toldLevel: 1 }));
  writeFileSync(D('gifts', 'active.json'), '{"id":"gift-drizzlehop","over":"d1"}');
  writeFileSync(D('state.json'), JSON.stringify({ version: 1, username: 'x', createdAt: iso(0), activeId: 'd1', nextEggNumber: 2, devmons: [{ id: 'd1', eggNumber: 1, kind: 'starter', space: { type: 'broad', key: 'starter' }, status: 'egg', minutes: 0, seed: 1, createdAt: iso(0) }] }));
  const run = () => execFileSync(process.execPath, ['--input-type=module', '-e', "const i=await import('./incubate.mjs'),l=await import('./level.mjs');i.update();l.refreshLevels();"], { cwd: at('skill', 'scripts', 'lib'), env: { ...process.env, DEVMON_HOME: data } });
  run(); const s = json('state.json'), [egg, d, second] = s.devmons;
  assert.deepEqual([d.kind, d.space.key, d.name, d.status, s.activeId], ['starter', 'starter', 'Drizzlehop', 'hatched', d.id]); assert.deepEqual([second.kind, second.name], ['scoped', 'Elephantea']);
  const since = { ...d.daily }; for (const day of early) { assert.equal(since[day], 300); delete since[day]; } assert.deepEqual(since, egg.daily);
  // evolved on its own art, with nothing for Claude to draw
  assert.ok(d.level >= 25, `Lv.${d.level}`); assert.equal(d.stage, 2); assert.equal(d.evolving ?? null, null); assert.deepEqual(d.creature.grid, examples.find((c) => c.id === 'drizzlehop').forms[1].grid);
  // without the skill, the extension reaches the same level from the same days
  const days = Object.fromEntries(Object.entries(d.daily).map(([day, min]) => [day, { min, spaces: ['a', 'b'] }]));
  const { level, stage, stats } = gifts.compute({ days }, d.start); assert.deepEqual({ level, stage, stats }, { level: d.level, stage: d.stage, stats: d.stats });
  run(); assert.deepEqual(json('state.json').devmons.map((x) => [x.minutes, x.xp]), s.devmons.map((x) => [x.minutes, x.xp])); // again adds nothing
  const cli = (...a) => execFileSync(process.execPath, [at('skill', 'scripts', 'devmon.mjs'), ...a, '--plain'], { env: { ...process.env, DEVMON_HOME: data, PATH: '/nowhere' }, encoding: 'utf8' });
  assert.match(cli('reset', '--plan'), /fresh starter egg.*Start Drizzlehop and Elephantea again/);
  assert.match(cli('reset', '--apply'), /Reset done/); const after = json('state.json').devmons; assert.deepEqual(after.map((x) => [x.kind, x.name, x.level ?? null]), [['starter', null, null], ['starter', 'Drizzlehop', 1], ['scoped', 'Elephantea', 1]]);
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
