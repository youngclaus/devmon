'use strict';
// devmon's sensor inside Obsidian. Obsidian already has access to the vault, so it reports note creates, edits,
// renames and deletes itself (with words and links added, counted here; never content) to devmon's event log.
// Installed and enabled by `/devmon obsidian install`; the vault never needs to move and macOS needs no permission.
const { Plugin, TFile } = require('obsidian');
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');

const IGNORE = /(^|\/)(\.obsidian|\.git|node_modules|\.trash)(\/|$)/;
const TEXT = /\.(md|markdown|txt|org)$/i;
const words = (s) => (s.match(/[\p{L}\p{N}'’-]+/gu) || []).length;
const links = (s) => (s.match(/\[\[[^\]\n]+\]\]|\]\([^)\n]+\)/g) || []).length;

module.exports = class Devmon extends Plugin {
  async onload() {
    this.root = this.app.vault.adapter.basePath; // the vault's folder on disk (desktop only)
    let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(this.root, this.manifest.dir, 'config.json'), 'utf8')); } catch {}
    this.data = cfg.dataDir || path.join(os.homedir(), '.devmon');
    this.counts = (await this.loadData())?.counts || {}; // per note: words and links last seen (numbers only)
    this.sensor = { seen: 0, recorded: 0, lastError: null, since: new Date().toISOString() };
    this.timers = new Map(); this.lastReport = 0;
    this.app.workspace.onLayoutReady(() => { // the vault's own startup "create" events aren't activity
      for (const [ev, kind] of [['create', 'create'], ['modify', 'edit'], ['delete', 'delete'], ['rename', 'rename']])
        this.registerEvent(this.app.vault.on(ev, (f) => this.queue(f, kind)));
    });
    this.checkIn();
    this.registerInterval(window.setInterval(() => this.checkIn(), 10 * 60000));
  }
  queue(f, kind) {
    if (!(f instanceof TFile) || IGNORE.test(f.path)) return;
    this.sensor.seen++;
    clearTimeout(this.timers.get(f.path));
    this.timers.set(f.path, setTimeout(() => { this.timers.delete(f.path); this.handle(f, kind); }, 1500)); // one event per burst
  }
  async handle(f, kind) {
    let wordsAdded = 0, linksAdded = 0;
    if (kind === 'delete') delete this.counts[f.path];
    else if (TEXT.test(f.path)) {
      try {
        const text = await this.app.vault.read(f), now = { w: words(text), l: links(text) }, before = this.counts[f.path];
        if (before) { wordsAdded = Math.max(0, now.w - before.w); linksAdded = Math.max(0, now.l - before.l); }
        else if (kind === 'create') { wordsAdded = now.w; linksAdded = now.l; } // an existing note seen for the first time is a baseline
        this.counts[f.path] = now;
      } catch {}
    }
    this.log({ src: 'folder', via: 'obsidian', kind: kind === 'rename' ? 'edit' : kind, root: this.root, file: path.join(this.root, f.path), wordsAdded, linksAdded });
    clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.saveData({ counts: this.counts }), 5000);
  }
  log(e) {
    try {
      if (fs.existsSync(path.join(this.data, 'paused'))) return; // /devmon pause
      const dir = path.join(this.data, 'events'); fs.mkdirSync(dir, { recursive: true });
      const t = new Date();
      fs.appendFileSync(path.join(dir, `${t.toISOString().slice(0, 7)}.jsonl`), JSON.stringify({ t: t.toISOString(), ...e }) + '\n');
      this.sensor.recorded++;
    } catch (err) { this.sensor.lastError = String(err?.message || err).slice(0, 200); }
    if (Date.now() - this.lastReport > 30000) { this.lastReport = Date.now(); this.checkIn(); }
  }
  checkIn() { // lets /devmon doctor see that this vault's plugin is running, and what it has seen
    try {
      const dir = path.join(this.data, 'obsidian'); fs.mkdirSync(dir, { recursive: true });
      const key = crypto.createHash('sha1').update(this.root).digest('hex').slice(0, 12);
      fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify({ vault: this.root, version: this.manifest.version, at: new Date().toISOString(), sensor: this.sensor }, null, 2));
    } catch {}
  }
  onunload() { this.saveData({ counts: this.counts }); }
};
