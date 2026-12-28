// Updates. Once a day it asks GitHub for the repo's newest release; if that's newer than this build it offers to install
// it. Nothing is installed without a click. A build made by hand has no release.json, so it never checks.
// - Just the extension: downloads devmon.vsix and hands it to the editor's own installer.
// - With the /devmon skill: downloads devmon.zip and runs its installer, which updates the skill and every editor.
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto'), zlib = require('zlib');
const { execFile } = require('child_process');
const DAY = 24 * 3600000;

const newer = (a, b) => { const n = (v) => String(v).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0), [x, y] = [n(a), n(b)]; for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

function unzip(buf, dir) { // our own zips only: stored or deflated files, no encryption
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('not a zip');
  for (let i = 0, at = buf.readUInt32LE(e + 16), n = buf.readUInt16LE(e + 10); i < n; i++) {
    const how = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nl = buf.readUInt16LE(at + 28), name = buf.toString('utf8', at + 46, at + 46 + nl), off = buf.readUInt32LE(at + 42);
    at += 46 + nl + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    const to = path.resolve(dir, name); if (!to.startsWith(path.resolve(dir) + path.sep)) throw new Error('unexpected path in the zip');
    if (name.endsWith('/')) { fs.mkdirSync(to, { recursive: true }); continue; }
    const s = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), raw = buf.subarray(s, s + size);
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, how === 8 ? zlib.inflateRawSync(raw) : raw);
  }
}

function updates(vscode, DATA, CFG) {
  let R = null; try { R = JSON.parse(fs.readFileSync(path.join(__dirname, 'release.json'), 'utf8')); } catch {}
  const FILE = path.join(DATA, 'update.json'), API = R?.api || 'https://api.github.com', want = CFG.skillDir ? 'devmon.zip' : 'devmon.vsix';
  const memo = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const keep = (x) => { try { fs.mkdirSync(DATA, { recursive: true }); const t = `${FILE}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify({ ...memo(), ...x })); fs.renameSync(t, FILE); } catch {} };
  let token = null, installing = false;

  const ask = (url, accept) => fetch(url, { headers: { accept, 'user-agent': 'devmon', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(60000) });
  // The repo can be private: GitHub answers 404 until you're signed in as someone who can see it.
  async function newest(byHand) {
    const url = `${API}/repos/${R.repo}/releases/latest`; let r = await ask(url, 'application/vnd.github+json');
    if ([401, 403, 404].includes(r.status) && !token) {
      const login = (o) => Promise.resolve(vscode.authentication.getSession('github', ['repo'], o)).catch(() => null);
      let s = await login({ silent: true });
      if (!s && (byHand || !memo().asked)) {
        if (!byHand) { keep({ asked: true }); if (await vscode.window.showInformationMessage('Sign in to GitHub so devmon can tell you about updates?', 'Sign in', 'Not now') !== 'Sign in') return null; }
        s = await login({ createIfNone: true });
      }
      if (!s) return byHand ? { problem: "devmon can't check for updates until you sign in to GitHub." } : null;
      token = s.accessToken; r = await ask(url, 'application/vnd.github+json');
      if (r.status === 404) return { problem: `Your GitHub account can't see ${R.repo}, or it has no releases yet. If you were invited, accept the invite first.` };
    }
    if (!r.ok) return { problem: `GitHub answered ${r.status}.` };
    const j = await r.json(), asset = j.assets?.find((a) => a.name === want); // a release still being built has no files yet
    return { version: String(j.tag_name).replace(/^v/, ''), page: j.html_url, asset };
  }
  async function install(n) {
    const r = await ask(n.asset.url, 'application/octet-stream'); if (!r.ok) throw new Error(`the download failed (${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer()), sum = /^sha256:([0-9a-f]{64})$/i.exec(n.asset.digest || '')?.[1];
    if (sum && crypto.createHash('sha256').update(buf).digest('hex') !== sum.toLowerCase()) throw new Error("the download doesn't match what was published");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devmon-update-'));
    try {
      if (!CFG.skillDir) { const f = path.join(dir, 'devmon.vsix'); fs.writeFileSync(f, buf); return await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(f)); }
      unzip(buf, dir); const real = CFG.node && fs.existsSync(CFG.node);
      await new Promise((ok, no) => execFile(real ? CFG.node : process.execPath, [path.join(dir, 'devmon', 'install.mjs'), '--update'], { cwd: dir, timeout: 5 * 60000, maxBuffer: 8 << 20, env: real ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
        (e, out) => (e ? no(new Error(String(out).split('\n').find((l) => /^(STOPPED|FAILED|NOT FOUND|MISSING)/.test(l)) || e.message)) : ok())));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
  // Installs after a click. Errors are always shown, since someone is waiting for it.
  async function update(n) {
    if (installing) return; installing = true;
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Updating devmon to ${n.version}…` }, () => install(n));
      vscode.window.showInformationMessage(`devmon ${n.version} is installed. Reload this window to use it.`, 'Reload').then((b) => b === 'Reload' && vscode.commands.executeCommand('workbench.action.reloadWindow'));
    } catch (e) { vscode.window.showWarningMessage(`devmon couldn't update: ${e.message}`); } finally { installing = false; }
  }
  async function check(byHand = false) {
    if (!R) { if (byHand) vscode.window.showInformationMessage('This devmon was built by hand, so it has no updates to check.'); return; }
    if (!byHand && Date.now() - (memo().checked || 0) < DAY) return; // one window a day does it
    keep({ checked: Date.now() });
    try {
      const n = await newest(byHand); if (!n) return;
      if (n.problem) { if (byHand) vscode.window.showWarningMessage(n.problem); return; }
      if (!newer(n.version, R.version) || !n.asset) { if (byHand) vscode.window.showInformationMessage(`devmon ${R.version} is the newest version.`); return; }
      // Not awaited: a notice nobody answered must not stop "Check for updates" from asking again.
      vscode.window.showInformationMessage(`devmon ${n.version} is ready. You have ${R.version}.`, 'Update', "What's new")
        .then((b) => { if (b === 'Update') update(n); if (b === "What's new") vscode.env.openExternal(vscode.Uri.parse(n.page)); });
    } catch (e) { if (byHand) vscode.window.showWarningMessage(`devmon couldn't check for updates: ${e.message}`); }
  }
  return {
    check, start(ctx) {
      ctx.subscriptions.push(vscode.commands.registerCommand('devmon.update', () => check(true))); if (!R) return;
      const soon = setTimeout(() => check(), R.wait ?? 30000), often = setInterval(() => check(), 3600000);
      ctx.subscriptions.push({ dispose: () => { clearTimeout(soon); clearInterval(often); } });
    },
  };
}
module.exports = Object.assign(updates, { newer, unzip });
