// Sidebar panel: draws devmons from the shared art in full colour, follows the editor's light/dark theme,
// and reports the theme's colours so new eggs created from this editor can be tinted with them.
import { devmonGrid, HATCH_MINUTES } from './art.mjs';

const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
let state = null, canCreate = false, compact = false, unfolded = false, drag = null, later = false;

const kind = () => (document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light') ? 'light' : 'dark');
const live = (d) => d.lastSignalAt && Date.now() - Date.parse(d.lastSignalAt) < 5 * 60000;
const label = (d) => (d.status !== 'hatched' ? `Egg ${d.eggNumber}` : d.name || `Unnamed (Egg ${d.eggNumber})`);
const space = (d) => (d.kind === 'starter' ? 'Starter' : d.space?.label || '');
const shown = (d) => d.forms?.find((f) => f.stage === d.formShown) ?? d.creature;
const moveLine = (m) => [m.kind, m.kind === 'hit' ? `power ${m.power}${Array.isArray(m.hits) ? ` x${m.hits[0]}-${m.hits[1]}` : ''}` : m.kind === 'shield' ? `blocks ${m.power}%` : m.kind === 'heal' ? `heals ${m.power}%` : `${m.kind === 'boost' ? '+' : '-'}${m.power} ${m.stat.toUpperCase()}`, m.priority ? 'first' : null, m.status ? `${m.status.chance}% ${m.status.name}` : null].filter(Boolean).join(' · ');
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const dot = () => { const s = el('span', 'dot'); s.title = 'Active right now'; return s; };

function sprite(d, px) { // drawn at whole-pixel scale for any canvas size (16, 20, 24 or 32), shown at px wide
  const c = document.createElement('canvas');
  const grid = devmonGrid(d, kind()), scale = Math.max(1, Math.floor(px / grid.length));
  c.width = c.height = grid.length * scale;
  c.style.width = c.style.height = `${px}px`; c.setAttribute('aria-hidden', 'true');
  const ctx = c.getContext('2d');
  grid.forEach((row, y) => row.forEach((col, x) => { if (col) { ctx.fillStyle = col; ctx.fillRect(x * scale, y * scale, scale, scale); } }));
  return c;
}

function hero(d) {
  const box = el('section', 'hero');
  const pic = sprite(d, Math.min(256, devmonGrid(d, kind()).length * 8)); // same pixel size at every stage, so evolved forms are bigger
  const egg = d.status !== 'hatched';
  pic.className = `sprite ${egg ? 'wobble' : 'bounce'}${live(d) || d.status === 'hatching' ? ' live' : ''}`;
  const title = el('div', 'title', label(d));
  if (live(d)) title.append(dot()); // active right now
  box.append(pic, title);
  const form = shown(d);
  if (form) box.append(el('div', 'kind', form.type));
  box.append(el('div', 'sub', d.kind === 'starter' && d.from ? `Starter · ${d.from}` : space(d)));
  if (d.status === 'hatching') {
    box.append(el('div', 'sub', 'Hatching…'));
  } else if (egg) {
    const m = Math.min(d.minutes || 0, HATCH_MINUTES);
    const bar = el('div', 'bar'); const fill = el('div', 'fill'); fill.style.width = `${(m / HATCH_MINUTES) * 100}%`; bar.append(fill);
    box.append(bar, el('div', 'sub', `${m}/${HATCH_MINUTES} active minutes`));
  } else {
    box.append(el('div', 'sub', `Lv.${d.level ?? 1} · stage ${d.stage ?? 1}`));
    if (d.xpNext) {
      const bar = el('div', 'bar'); const fill = el('div', 'fill'); fill.style.width = `${((d.xpInto || 0) / d.xpNext) * 100}%`; bar.append(fill);
      box.append(bar, el('div', 'sub', `${d.xpInto}/${d.xpNext} XP to Lv.${(d.level ?? 1) + 1}`));
    }
    const more = compact ? el('div', 'more') : box; // compact: these fold away, everything else stays
    if (d.traits?.length) { const chips = el('div', 'traits'); for (const t of d.traits) chips.append(el('span', 'trait', t)); more.append(chips); }
    if ((d.forms?.length ?? 0) > 1) { // pick which unlocked form is shown
      const picker = el('div', 'forms');
      for (const f of d.forms) {
        const b = el('button', f.stage === (d.formShown ?? d.stage) ? 'form on' : 'form', `Stage ${f.stage}`);
        b.title = f.type; b.onclick = () => vscode.postMessage({ type: 'form', id: d.id, stage: f.stage }); picker.append(b);
      }
      more.append(picker);
    }
    if (d.evolving) box.append(el('div', 'sub', `Evolving to stage ${d.evolving.to}…`));
    if (d.moves?.length) { // only the moves it has: the signature starred first
      const list = el('div', 'moves');
      for (const m of [...d.moves].sort((a, b) => b.signature - a.signature)) {
        const row = el('div', 'move'); row.append(el('span', 'slot', m.signature ? '★' : ''), el('span', 'mname', m.name), el('span', 'mkind', moveLine(m)));
        row.title = m.description || ''; list.append(row);
      }
      more.append(list);
    }
    if (d.offer?.status === 'ready') {
      const o = el('div', 'offer'), m = d.offer.move;
      o.append(el('div', null, `New move at Lv.${d.offer.level}: ${m.name}`), el('div', 'sub', `${moveLine(m)}${m.description ? ` · ${m.description}` : ''}`));
      const bs = el('div', 'forms');
      const others = (d.moves || []).filter((x) => !x.signature); // replace a named move, never a slot number
      for (const [text, msg] of [...others.map((x, i) => [`Replace ${x.name}`, { type: 'learn', slot: i + 1 }]), ['Skip', { type: 'skip' }]]) {
        const b = el('button', 'form', text); b.onclick = () => vscode.postMessage({ ...msg, id: d.id }); bs.append(b);
      }
      o.append(bs, el('div', 'sub', 'Skipped or replaced moves are gone for good.'));
      box.append(o);
    }
    if (d.stats) {
      const row = el('div', 'stats');
      for (const [k, name] of [['hp', 'HP'], ['atk', 'ATK'], ['df', 'DF'], ['spd', 'SPD']]) { const c = el('div', 'stat'); c.append(el('div', 'v', String(d.stats[k])), el('div', 'k', name)); row.append(c); }
      more.append(row);
    }
    if (compact && more.firstChild) {
      const fold = el('details', 'fold'); fold.open = unfolded; fold.append(el('summary', null, 'Details'), more);
      fold.ontoggle = () => { if (fold.open !== unfolded) { unfolded = fold.open; vscode.postMessage({ type: 'details', open: unfolded }); } };
      const offer = box.querySelector('.offer'); offer ? offer.before(fold) : box.append(fold); // a move waiting for an answer stays in view
    }
    if (!d.name) { const b = el('button', null, 'Name it'); b.onclick = () => vscode.postMessage({ type: 'name', id: d.id }); box.append(b); }
  }
  return box;
}

// ---------- your order: drag a devmon up or down, or focus it and press Alt+Up / Alt+Down ----------
const rows = () => [...app.querySelectorAll('.row')];
const sendOrder = (ids) => { const by = new Map(state.devmons.map((d) => [d.id, d])); state.devmons = [...ids.map((id) => by.get(id)), ...state.devmons.filter((d) => !ids.includes(d.id))]; vscode.postMessage({ type: 'order', ids: state.devmons.map((d) => d.id) }); };
function movable(li, d) {
  li.dataset.id = d.id; li.tabIndex = 0; li.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
  li.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && li.onclick) { e.preventDefault(); return li.onclick(); }
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault(); const ids = rows().map((r) => r.dataset.id), i = ids.indexOf(d.id), j = i + (e.key === 'ArrowUp' ? -1 : 1);
    if (j < 0 || j >= ids.length) return;
    ids.splice(j, 0, ids.splice(i, 1)[0]); sendOrder(ids); render(); rows().find((r) => r.dataset.id === d.id)?.focus();
  });
  li.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = { li, y: e.clientY, scroll: scrollY, on: false }; li.setPointerCapture(e.pointerId); }); // capture now: a quick flick leaves the row at once
  li.addEventListener('pointermove', (e) => {
    if (drag?.li !== li) return;
    if (!drag.on) {
      if (Math.abs(e.clientY - drag.y) < 5) return;
      const all = rows(), gap = all.length > 1 ? all[1].getBoundingClientRect().top - all[0].getBoundingClientRect().bottom : 0;
      Object.assign(drag, { on: true, all, from: all.indexOf(li), to: all.indexOf(li), h: li.offsetHeight + gap, mid: all.map((r) => { const b = r.getBoundingClientRect(); return b.top + scrollY + b.height / 2; }) });
      li.classList.add('held'); app.classList.add('sorting');
    }
    const edge = 28; if (e.clientY < edge) scrollBy(0, -8); else if (e.clientY > innerHeight - edge) scrollBy(0, 8);
    const dy = e.clientY - drag.y + scrollY - drag.scroll, at = drag.mid[drag.from] + dy;
    drag.to = drag.mid.filter((m, i) => i !== drag.from && m < at).length;
    li.style.transform = `translateY(${dy}px)`;
    drag.all.forEach((r, i) => { if (r !== li) r.style.transform = i > drag.from && i <= drag.to ? `translateY(${-drag.h}px)` : i < drag.from && i >= drag.to ? `translateY(${drag.h}px)` : ''; });
  });
  const drop = (keep) => {
    if (drag?.li !== li) return; const g = drag; drag = null; if (!g.on) { if (later) render(); return; }
    app.classList.remove('sorting');
    li.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, { capture: true, once: true }); // letting go isn't a click
    if (keep && g.to !== g.from) { const ids = g.all.map((r) => r.dataset.id); ids.splice(g.to, 0, ids.splice(g.from, 1)[0]); sendOrder(ids); }
    setTimeout(render); // after the click that follows a pointerup
  };
  li.addEventListener('pointerup', () => drop(true)); li.addEventListener('pointercancel', () => drop(false));
}
function compactRow(d, active) { // picture, name and level, nothing else
  const li = el('li', `row small${active ? ' active' : d.stashed ? ' stashed' : ''}`), box = el('div', 'pic'), n = devmonGrid(d, kind()).length;
  box.append(sprite(d, n * 2)); // two screen pixels per art pixel, so evolved forms are bigger here too
  li.append(box, el('div', 'name', label(d)), el('div', 'lv', d.status === 'egg' ? `${Math.min(d.minutes || 0, HATCH_MINUTES)}/${HATCH_MINUTES} min` : d.status === 'hatching' ? 'Hatching…' : `Lv.${d.level ?? 1}`));
  return li;
}

function render() {
  if (drag) { later = true; return; } // never redraw under someone's pointer
  later = false; const top = scrollY, focused = document.activeElement?.dataset?.id, folding = document.activeElement?.tagName === 'SUMMARY';
  draw(); if (folding) app.querySelector('summary')?.focus({ preventScroll: true }); scrollTo(0, top);
  const born = fresh && rows().find((r) => r.dataset.id === fresh); if (born) { fresh = null; born.classList.add('new'); born.scrollIntoView({ block: 'nearest' }); } // show where the new egg went
  if (focused) rows().find((r) => r.dataset.id === focused)?.focus({ preventScroll: true });
}
function draw() {
  app.replaceChildren();
  const all = (state?.devmons || []).filter((d) => !d.retired).sort((a, b) => (a.stashed ? 1 : 0) - (b.stashed ? 1 : 0)); // stashed last
  if (!all.length) { app.append(el('p', 'empty', canCreate ? "You don't have a devmon yet. Run /devmon setup in Claude Code to get your starter egg, or add one from a file." : "You don't have a devmon yet. If someone gave you a devmon file, add it here.")); const b = el('button', null, 'Add from file'); b.onclick = () => vscode.postMessage({ type: 'add' }); app.append(b); return; }
  const active = all.find((d) => d.id === state.activeId) || all[0];
  app.append(hero(active));
  if (all.length > 1) {
    app.append(el('h3', null, 'Your devmons'));
    const list = el('ul', 'list');
    for (const d of all) {
      const li = compact ? compactRow(d, d.id === active.id) : el('li', d.id === active.id ? 'row active' : d.stashed ? 'row stashed' : 'row');
      if (d.id === active.id) li.setAttribute('aria-current', 'true');
      li.title = d.id === active.id ? 'Your active devmon' : d.stashed ? `Stashed: bring it back with /devmon swap ${d.name}` : 'Make active';
      movable(li, d);
      if (d.id !== active.id && !d.stashed) li.onclick = () => vscode.postMessage({ type: 'switch', id: d.id });
      list.append(li); if (compact) continue;
      const info = el('div', 'info');
      const st = d.status === 'egg' ? `${Math.min(d.minutes || 0, HATCH_MINUTES)}/${HATCH_MINUTES} min` : d.status === 'hatching' ? 'hatching…' : `${shown(d)?.type ?? 'hatched'} · Lv.${d.level ?? 1}`;
      const name = el('div', 'name', label(d)); if (live(d) && !d.stashed) name.append(dot());
      info.append(name, el('div', 'sub', `${space(d)} · ${st}${d.stashed ? ' · stashed' : ''}`));
      li.append(sprite(d, 32), info);
    }
    app.append(list);
  }
}

// ---------- Create devmon: a button that opens a list of everything that can still get one ----------
// Lives outside #app, so the regular redraws never touch it while it's open.
const make = document.getElementById('make'); let menu = null, options = null, fresh = null;
function closeMenu(focus) { menu?.remove(); menu = null; options = null; const b = make.querySelector('.create'); b?.setAttribute('aria-expanded', 'false'); if (focus) b?.focus(); }
function openMenu() {
  menu = el('div', 'menu'); menu.append(el('div', 'note', 'Looking for what can have one…')); make.append(menu);
  make.querySelector('.create').setAttribute('aria-expanded', 'true'); vscode.postMessage({ type: 'options' }); menu.scrollIntoView({ block: 'nearest' });
}
function fillMenu(m) {
  if (!menu) return; menu.replaceChildren();
  if (m.err) { menu.append(el('div', 'note', m.err)); return; }
  options = m.rows; const can = options.filter((o) => !o.has && !o.why), list = el('div', 'opts'), find = el('input');
  find.type = 'search'; find.placeholder = 'Find an app or project'; find.setAttribute('aria-label', find.placeholder);
  const show = () => {
    list.replaceChildren(); const q = find.value.trim().toLowerCase(); let group = null;
    for (const o of can.filter((x) => x.label.toLowerCase().includes(q))) {
      if (o.group !== group) list.append(el('div', 'group', group = o.group));
      const b = el('button', 'opt', o.label); b.onclick = () => { list.querySelectorAll('button').forEach((x) => { x.disabled = true; }); b.textContent = `Creating ${o.label}…`; vscode.postMessage({ type: 'create', key: o.key }); }; list.append(b);
    }
    if (!list.children.length) list.append(el('div', 'note', q ? `Nothing here matches “${find.value.trim()}”.` : 'Everything you can track already has a devmon.'));
    if (!q) { // say why something is missing rather than leaving it out silently
      const no = options.filter((o) => !o.has && o.why), whys = new Map(); for (const o of no) whys.set(o.why, [...(whys.get(o.why) || []), o.label]);
      for (const [why, names] of whys) list.append(el('div', 'note', `Can’t add ${names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')}: ${why}`));
    }
  };
  find.oninput = show; if (can.length > 6) menu.append(find); menu.append(list); show(); (can.length > 6 ? find : list.querySelector('button'))?.focus(); menu.scrollIntoView({ block: 'nearest' });
}
make.addEventListener('keydown', (e) => {
  if (!menu) return; if (e.key === 'Escape') { e.preventDefault(); return closeMenu(true); }
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return; e.preventDefault();
  const all = [...menu.querySelectorAll('input, button.opt')], i = all.indexOf(document.activeElement); all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
});
const tip = document.getElementById('tip');
function drawTip(on) { if (on && !tip.firstChild) tip.append('Type ', el('code', null, '/devmon help'), ' in Claude Code to see every command.'); else if (!on) tip.replaceChildren(); }
function drawMake(on) {
  if (!on) return make.replaceChildren(); if (make.firstChild) return;
  const b = el('button', 'create', '+ Create devmon'); b.setAttribute('aria-expanded', 'false'); b.onclick = () => (menu ? closeMenu() : openMenu()); make.append(b);
}

const openAgain = () => { if (menu) { closeMenu(); openMenu(); } };
function reportTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (n) => css.getPropertyValue(n).trim();
  vscode.postMessage({ type: 'theme', kind: kind(), accent: v('--vscode-focusBorder') || v('--vscode-button-background'), background: v('--vscode-editor-background') });
}

window.addEventListener('message', (e) => {
  if (e.data?.type === 'options') fillMenu(e.data);
  if (e.data?.type === 'created') { if (e.data.ok) { fresh = e.data.id; closeMenu(true); render(); } else openAgain(); }
  if (e.data?.type === 'state') { state = e.data.state; compact = !!e.data.compact; unfolded = !!e.data.details; canCreate = !!e.data.canCreate; render(); drawMake(canCreate && e.data.ready); drawTip(canCreate); } });
new MutationObserver(() => { render(); reportTheme(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
setInterval(render, 30000); // keeps "live" honest between state changes
vscode.postMessage({ type: 'ready' });
reportTheme();
