// The update check against a pretend GitHub and a pretend editor.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.env.DEVMON_HOME = mkdtempSync(join(tmpdir(), 'devmon-test-'));
const { zip } = await import('../skill/scripts/lib/ide.mjs');
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'skill', 'extension', 'media', 'update.js'), require = createRequire(import.meta.url);

async function setup({ secret = null, signedIn = null, answer = () => undefined, latest = '0.9.0', bad = false, installer = null, own = '0.8.0' } = {}) {
  const file = installer ? zip([{ name: 'devmon/install.mjs', data: Buffer.from(installer) }]) : Buffer.from('a vsix'), name = installer ? 'devmon.zip' : 'devmon.vsix', seen = [];
  const server = http.createServer((q, r) => {
    seen.push(q.headers.authorization ?? null); if (secret && q.headers.authorization !== `Bearer ${secret}`) { r.statusCode = 404; return r.end('{}'); }
    if (q.url === '/file') return r.end(file);
    r.setHeader('content-type', 'application/json'); const port = server.address().port;
    r.end(JSON.stringify({ tag_name: `v${latest}`, html_url: 'http://x', assets: latest === 'building' ? [] : [{ name, url: `http://127.0.0.1:${port}/file`, digest: `sha256:${bad ? '0'.repeat(64) : createHash('sha256').update(file).digest('hex')}` }] }));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(join(tmpdir(), 'devmon-up-')), data = join(dir, 'data'), said = [], ran = []; mkdirSync(data);
  copyFileSync(SRC, join(dir, 'update.js')); writeFileSync(join(dir, 'release.json'), JSON.stringify({ version: own, repo: 'a/devmon', api: `http://127.0.0.1:${server.address().port}` }));
  const say = async (m, ...b) => { said.push(m); return answer(m, b); };
  const vscode = {
    window: { showInformationMessage: say, showWarningMessage: say, withProgress: (o, f) => f() }, ProgressLocation: { Notification: 15 }, Uri: { file: (f) => ({ fsPath: f }), parse: (u) => u }, env: { openExternal() {} },
    commands: { executeCommand: async (c, a) => { ran.push([c, a?.fsPath ? readFileSync(a.fsPath, 'utf8') : a]); }, registerCommand() {} },
    authentication: { getSession: async (_p, _s, o) => (signedIn && (o.silent ? signedIn.already : true) ? { accessToken: signedIn.token } : null) },
  };
  const u = require(join(dir, 'update.js'))(vscode, data, installer ? { skillDir: '/x', node: process.execPath } : {});
  return { u, said, ran, seen, data, close: () => server.close(), settle: () => new Promise((ok) => setTimeout(ok, installer ? 1500 : 200)) };
}
const update = (m, b) => (b.includes('Update') ? 'Update' : undefined);

test('a new version is offered, and only installed after a click', async () => {
  const a = await setup(); await a.u.check(); await a.settle(); a.close();
  assert.deepEqual(a.said, ['devmon 0.9.0 is ready. You have 0.8.0.']); assert.deepEqual(a.ran, []);
  const b = await setup({ answer: update }); await b.u.check(); await b.settle(); b.close();
  assert.deepEqual(b.ran, [['workbench.extensions.installExtension', 'a vsix']]); assert.match(b.said.at(-1), /installed\. Reload/);
});
test('it checks once a day, but by hand any time, even with a notice still open', async () => {
  const a = await setup({ answer: () => new Promise(() => {}) }); await a.u.check(); await a.u.check(); assert.equal(a.said.length, 1); await a.u.check(true); assert.equal(a.said.length, 2); a.close();
});
test('nothing is offered when up to date, or while a release has no files yet', async () => {
  for (const o of [{ latest: '0.8.0' }, { latest: '0.7.0' }, { latest: 'building' }]) { const a = await setup(o); await a.u.check(); a.close(); assert.deepEqual(a.said, []); }
});
test('private repo: asks for a sign-in once, then stays quiet if refused', async () => {
  const a = await setup({ secret: 't' }); await a.u.check(); a.close(); assert.deepEqual(a.said, ['Sign in to GitHub so devmon can tell you about updates?']);
  writeFileSync(join(a.data, 'update.json'), JSON.stringify({ asked: true })); await a.u.check(); assert.equal(a.said.length, 1);
});
test('private repo: uses the sign-in, and explains when the account has no access', async () => {
  const a = await setup({ secret: 't', signedIn: { token: 't', already: true }, answer: update }); await a.u.check(); await a.settle(); a.close(); assert.equal(a.ran.length, 1);
  const b = await setup({ secret: 't', signedIn: { token: 'other', already: true } }); await b.u.check(true); b.close(); assert.match(b.said[0], /can't see a\/devmon.*accept the invite/);
});
test('a download that does not match what was published is refused', async () => {
  const a = await setup({ bad: true, answer: update }); await a.u.check(); await a.settle(); a.close(); assert.deepEqual(a.ran, []); assert.match(a.said.at(-1), /doesn't match/);
});
test('with the skill: runs the installer, and passes on why it stopped', async () => {
  const a = await setup({ installer: "console.log('INSTALLED: VS Code')", answer: update }); await a.u.check(); await a.settle(); a.close(); assert.match(a.said.at(-1), /installed\. Reload/);
  const b = await setup({ installer: "console.log('STOPPED, nothing was changed: x.js'); process.exit(3)", answer: update }); await b.u.check(); await b.settle(); b.close(); assert.match(b.said.at(-1), /STOPPED, nothing was changed: x\.js/);
});
test('offline, it says nothing unless asked', async () => {
  const a = await setup(); a.close(); await new Promise((ok) => setTimeout(ok, 50)); await a.u.check(); assert.deepEqual(a.said, []); await a.u.check(true); assert.match(a.said[0], /couldn't check/);
});
test('temporary files are cleaned up', () => { assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith('devmon-update-')), []); });
