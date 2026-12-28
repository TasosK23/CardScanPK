const API = 'https://api.tcgdex.net/v2/en';
const view = document.getElementById('view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today = () => new Date().toLocaleDateString('sv');

// ---------- storage (IndexedDB, one record) ----------
const blank = () => ({ cards: [], wishlist: [], folders: ['My binder'], history: [],
  settings: { currency: 'eur', condition: 'Near Mint', percent: { ...DEFAULT_PERCENT } } });
let state = blank(), db;

function openDb() {
  return new Promise((ok, fail) => {
    const req = indexedDB.open('cardscannerpk', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('state');
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}
function load() {
  return new Promise(ok => {
    const req = db.transaction('state').objectStore('state').get('main');
    req.onsuccess = () => ok(req.result);
    req.onerror = () => ok(null);
  });
}
function save() {
  snapshot();
  if (!db) return;
  const tx = db.transaction('state', 'readwrite');
  tx.objectStore('state').put(state, 'main');
  tx.onerror = () => toast('Could not save');
}

// ---------- values ----------
const cur = () => state.settings.currency;
const money = n => n == null ? 'No price' : (cur() === 'eur' ? '€' : '$') + n.toFixed(2);
const unit = (e, c = cur()) => estimate(e.price[c], e.condition, state.settings.percent);
const total = (list, c = cur()) => list.reduce((sum, e) => sum + (unit(e, c) || 0) * e.qty, 0);
function snapshot() {
  const point = { date: today(), eur: total(state.cards, 'eur'), usd: total(state.cards, 'usd') };
  const last = state.history[state.history.length - 1];
  if (last && last.date === point.date) Object.assign(last, point);
  else if (state.cards.length) state.history.push(point);
}

// ---------- network ----------
const memo = new Map();
async function api(path) {
  if (memo.has(path)) return memo.get(path);
  const res = await fetch(API + path);
  if (!res.ok) throw new Error('Server answered ' + res.status);
  const data = await res.json();
  memo.set(path, data);
  return data;
}
function prices(card, finish) {
  return { eur: basePrice(card, finish, 'eur', state.rate), usd: basePrice(card, finish, 'usd') };
}
// Special versions file (rebuilt daily in the repo) and today's dollar to euro rate.
const VARIANTS_URL = 'https://raw.githubusercontent.com/TasosK23/CardScanPK/main/data/variants.json';
let extras = null, extrasAt = 0;
async function loadExtras() {
  if (extras && Date.now() - extrasAt < 3600e3) return;
  await Promise.all([
    fetch(VARIANTS_URL, { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).then(d => { if (d) { extras = d; extrasAt = Date.now(); } }).catch(() => {}),
    fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR').then(r => r.ok ? r.json() : null).then(d => { if (d?.rates?.EUR) state.rate = d.rates.EUR; }).catch(() => {})
  ]);
}
const allFinishes = card => choicesFor(card, extras);
async function refresh(force) {
  const stale = state.cards.filter(e => e.finishKey !== 'other' && (force || Date.now() - e.checked > 12 * 3600e3));
  let failed = 0;
  for (const id of new Set(stale.map(e => e.id))) {
    try {
      memo.delete('/cards/' + id);
      const card = await api('/cards/' + encodeURIComponent(id));
      await loadExtras();
      for (const e of state.cards.filter(x => x.id === id && x.finishKey !== 'other')) {
        const finish = allFinishes(card).find(f => f.key === e.finishKey || f.label === e.finish);
        if (!finish && e.finishKey.startsWith('tp') && !extras) continue; // keep the last price while offline
        e.price = prices(card, finish);
        e.checked = Date.now();
      }
    } catch { failed++; }
  }
  if (stale.length) save();
  return failed;
}

// ---------- shared pieces ----------
const buzz = ms => navigator.vibrate?.(ms);
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const HUES = { Mint: '#38d9c5', 'Near Mint': '#4ade80', Excellent: '#a3e635', Good: '#facc15', 'Light Played': '#fb923c', Played: '#f87171', Poor: '#c084fc' };
const TYPE_HUES = { Grass: '#4ade80', Fire: '#fb7a3c', Water: '#38bdf8', Lightning: '#facc15', Psychic: '#c084fc', Fighting: '#d97757',
  Darkness: '#64748b', Metal: '#a8b5c8', Fairy: '#f472b6', Dragon: '#d4a72c', Colorless: '#d6d3d1' };
function countTo(el, target) {
  if (target == null || calm()) return el.textContent = money(target);
  const from = +el.dataset.value || 0, start = performance.now();
  el.dataset.value = target;
  const step = now => {
    if (el.dataset.value != target) return;
    const t = Math.min(1, (now - start) / 350);
    el.textContent = money(from + (target - from) * t);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
// The card picture follows your finger.
function tilt(el) {
  if (!el || calm()) return;
  el.onpointermove = ev => {
    const r = el.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width - 0.5, y = (ev.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(700px) rotateY(${x * 22}deg) rotateX(${-y * 22}deg) scale(1.03)`;
  };
  el.onpointerleave = el.onpointerup = el.onpointercancel = () => el.style.transform = '';
}
const stepper = value => `<div class="stepper"><button type="button" data-step="-1" aria-label="One less">−</button>
  <input id="qty" type="number" min="1" max="999" value="${value}"><button type="button" data-step="1" aria-label="One more">+</button></div>`;
function onStepper() {
  const input = view.querySelector('#qty');
  view.querySelectorAll('[data-step]').forEach(b => b.onclick = () => {
    input.value = Math.min(999, Math.max(1, (+input.value || 1) + +b.dataset.step));
    input.dispatchEvent(new Event('change'));
    buzz(15);
  });
}
let toastTimer;
function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.style.display = 'none', 2000);
}
const thumb = image => image ? `<img class="thumb" loading="lazy" alt="" src="${esc(image)}/low.webp">` : '<span class="thumb"></span>';
const entryRow = e => `<a class="box row" href="#/entry/${esc(e.uid)}">${thumb(e.image)}
  <span class="grow"><b>${esc(e.name)}</b><br><span class="dim">${esc(e.set)} · ${esc(e.number)}<br>${esc(e.finish)} · ${esc(e.condition)} · ×${e.qty}</span></span>
  <b>${money(unit(e) == null ? null : unit(e) * e.qty)}</b></a>`;
const gridCard = (c, missing) => `<a href="#/card/${esc(c.id)}" class="${missing ? 'missing' : ''}">
  ${c.image ? `<img loading="lazy" alt="" src="${esc(c.image)}/low.webp">` : '<div class="ph"></div>'}${esc(c.name)} #${esc(c.localId)}</a>`;
const chips = (name, items, chosen) => `<div class="chips" data-group="${name}">${items.map(([v, label]) =>
  `<button type="button" data-v="${esc(v)}" class="${v === chosen ? 'on' : ''}" style="${HUES[v] ? '--hue:' + HUES[v] : ''}">${esc(label)}</button>`).join('')}</div>`;
function onChips(name, fn) {
  const group = view.querySelector(`[data-group="${name}"]`);
  group.onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    group.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    fn(b.dataset.v);
  };
}
const options = (list, chosen) => list.map(v => `<option ${v === chosen ? 'selected' : ''}>${esc(v)}</option>`).join('');

// ---------- screens ----------
function home() {
  const points = state.history.map(p => p[cur()]);
  const max = Math.max(...points, 1);
  const line = points.map((v, i) => `${i * 300 / (points.length - 1)},${85 - v / max * 80}`).join(' ');
  const best = [...state.cards].sort((a, b) => (unit(b) || 0) - (unit(a) || 0)).slice(0, 3);
  const recent = [...state.cards].sort((a, b) => b.added - a.added).slice(0, 3);
  const count = state.cards.reduce((n, e) => n + e.qty, 0);
  const unpriced = state.cards.filter(e => e.price[cur()] == null).length;
  view.innerHTML = `<h1>My collection</h1>
    <div class="banner"><div>Estimated value</div><div class="big" id="total"></div>
    <div>${count} card${count === 1 ? '' : 's'}${unpriced ? ` (${unpriced} without a price)` : ''}</div></div>
    ${points.length > 1 ? `<div class="box"><div class="dim" id="point">Value over time. Touch the chart.</div><svg id="chart" viewBox="0 0 300 90" preserveAspectRatio="none"><polyline fill="none" stroke="#38d9c5" stroke-width="3" points="${line}"/></svg></div>` : ''}
    ${state.cards.length ? `<h2>Most valuable</h2>${best.map(entryRow).join('')}<h2>Recently added</h2>${recent.map(entryRow).join('')}`
      : '<a class="box" href="#/scan">No cards yet. Tap here to scan your first one.</a>'}`;
  countTo(document.getElementById('total'), total(state.cards));
  const chart = document.getElementById('chart');
  if (chart) chart.onpointerdown = chart.onpointermove = ev => {
    const r = chart.getBoundingClientRect();
    const i = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * (points.length - 1));
    document.getElementById('point').textContent = `${state.history[i].date}: ${money(points[i])}`;
  };
}

let lastQuery = '';
function search() {
  view.innerHTML = `<h1>Search</h1>
    <form id="f"><input id="q" placeholder="Name, or number like 136/189" value="${esc(lastQuery)}"><label></label><button class="main">Search</button></form>
    <p><a class="box" href="#/sets">Browse sets</a></p><div id="results"></div>`;
  const out = document.getElementById('results');
  const run = async () => {
    lastQuery = document.getElementById('q').value.trim();
    if (!lastQuery) return;
    out.textContent = 'Searching…';
    try {
      const found = await findCards(lastQuery);
      out.innerHTML = found.length
        ? `<div class="dim">${found.length} found${found.length > 60 ? ', showing 60. Add the number to narrow it.' : ''}</div><div class="grid">${found.slice(0, 60).map(c => gridCard(c)).join('')}</div>`
        : 'No cards found.';
    } catch { out.textContent = 'Could not reach the card database. Check your connection and try again.'; }
  };
  document.getElementById('f').onsubmit = ev => { ev.preventDefault(); run(); };
  if (lastQuery) run();
}
async function findCards(q) {
  const m = q.match(/^([A-Za-z]{0,4}\d{1,4})\s*(?:\/\s*[A-Za-z]{0,4}(\d{1,4}))?$/);
  if (!m) return api('/cards?name=' + encodeURIComponent(q));
  const ids = [...new Set([m[1].toUpperCase(), /^\d+$/.test(m[1]) ? m[1].padStart(3, '0') : m[1], /^\d+$/.test(m[1]) ? String(+m[1]) : m[1]])];
  let cards = (await Promise.all(ids.map(n => api('/cards?localId=eq:' + encodeURIComponent(n))))).flat();
  if (m[2]) {
    const sets = await api('/sets');
    const match = new Set(sets.filter(s => s.cardCount && s.cardCount.official === +m[2]).map(s => s.id));
    cards = cards.filter(c => match.has(c.id.slice(0, c.id.lastIndexOf('-'))));
  }
  return cards;
}

async function sets(alive) {
  view.innerHTML = '<h1>Sets</h1><input id="filter" placeholder="Filter sets"><div id="list">Loading…</div>';
  const list = document.getElementById('list');
  const all = [...await api('/sets')].reverse();
  if (!alive()) return;
  const draw = text => list.innerHTML = all.filter(s => s.name.toLowerCase().includes(text.toLowerCase())).map(s => {
    const owned = new Set(state.cards.filter(e => e.setId === s.id).map(e => e.id)).size;
    return `<a class="box" href="#/set/${esc(s.id)}"><b>${esc(s.name)}</b><br><span class="dim">${owned} of ${s.cardCount.total} owned</span></a>`;
  }).join('');
  document.getElementById('filter').oninput = ev => draw(ev.target.value);
  draw('');
}
async function setPage(alive, id) {
  view.innerHTML = 'Loading…';
  const set = await api('/sets/' + encodeURIComponent(id));
  if (!alive()) return;
  const owned = new Set(state.cards.map(e => e.id));
  view.innerHTML = `<h1>${esc(set.name)}</h1><div class="dim">${set.cards.filter(c => owned.has(c.id)).length} of ${set.cards.length} owned. Missing cards are faded.</div>
    <div class="grid">${set.cards.map(c => gridCard(c, !owned.has(c.id))).join('')}</div>`;
}

async function cardPage(alive, id) {
  view.innerHTML = 'Loading…';
  memo.delete('/cards/' + id); // always look finishes and prices up live
  const [card] = await Promise.all([api('/cards/' + encodeURIComponent(id)), loadExtras()]);
  if (!alive()) return;
  const finishes = allFinishes(card);
  const pick = { finish: finishes[0].key, condition: state.settings.condition };
  view.innerHTML = `${card.image ? `<img class="hero" draggable="false" alt="${esc(card.name)}" src="${esc(card.image)}/high.webp">` : ''}
    <h1>${esc(card.name)} ${(card.types || []).map(t => `<span class="badge" style="background:${TYPE_HUES[t] || '#d6d3d1'}">${esc(t)}</span>`).join('')}</h1><div class="dim">${esc(card.set.name)} · #${esc(card.localId)} · ${esc(card.rarity || '')}</div>
    <label>Finish</label>${chips('finish', finishes.map(f => [f.key, f.label]), pick.finish)}
    <label>Condition</label>${chips('condition', CONDITIONS.map(c => [c, c]), pick.condition)}
    <div class="box"><div class="dim">Estimated value of one copy</div><div class="big" id="value"></div><div class="dim" id="source"></div></div>
    <label for="qty">Quantity</label>${stepper(1)}
    <label for="folder">Folder</label><select id="folder">${options(state.folders)}</select>
    <label></label><button class="main" id="add">Add to collection</button>
    <label></label><button id="wish">${state.wishlist.some(w => w.id === id) ? 'Remove from wishlist' : 'Add to wishlist'}</button>
    <p><a class="box center" href="#/scan">Scan another card</a></p>`;
  onStepper();
  tilt(view.querySelector('.hero'));
  const chosen = () => finishes.find(f => f.key === pick.finish);
  const show = () => {
    const value = document.getElementById('value');
    countTo(value, estimate(basePrice(card, chosen(), cur(), state.rate), pick.condition, state.settings.percent));
    document.getElementById('source').textContent = chosen().extra
      ? `TCGplayer US price, ${extras.updated}${cur() === 'eur' ? ', converted to euros' : ''}`
      : cur() === 'eur' ? 'Cardmarket trend price' : 'TCGplayer market price';
    value.style.color = HUES[pick.condition];
  };
  onChips('finish', v => { pick.finish = v; show(); });
  onChips('condition', v => { pick.condition = v; show(); });
  show();
  document.getElementById('add').onclick = () => {
    const finish = chosen();
    const label = finish.label;
    const qty = Math.min(999, Math.max(1, Math.floor(+document.getElementById('qty').value) || 1));
    const folder = document.getElementById('folder').value;
    addEntry(card, finish, pick.condition, qty, folder);
    save();
    buzz(40);
    toast('Added');
  };
  document.getElementById('wish').onclick = ev => {
    const i = state.wishlist.findIndex(w => w.id === id);
    if (i >= 0) state.wishlist.splice(i, 1);
    else state.wishlist.push({ id, name: card.name, localId: card.localId, image: card.image || '' });
    ev.target.textContent = i >= 0 ? 'Add to wishlist' : 'Remove from wishlist';
    save();
  };
}

function addEntry(card, finish, condition, qty, folder) {
  const same = state.cards.find(e => e.id === card.id && e.finish === finish.label && e.condition === condition && e.folder === folder);
  if (same) same.qty += qty;
  else state.cards.push({ uid: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), id: card.id, name: card.name,
    set: card.set.name, setId: card.set.id, number: card.localId, rarity: card.rarity || '', image: card.image || '',
    finishKey: finish.key, finish: finish.label, condition, language: 'English',
    qty, folder, added: Date.now(), checked: Date.now(), price: prices(card, finish) });
}

function entryPage(alive, uid) {
  const e = state.cards.find(x => x.uid === uid);
  if (!e) return location.hash = '#/collection';
  view.innerHTML = `<h1>${esc(e.name)}</h1><div class="dim">${esc(e.set)} · #${esc(e.number)} · ${esc(e.finish)} · ${esc(e.rarity)}</div>
    <div class="box"><div class="dim">Estimated value of one copy</div><div class="big" id="value">${money(unit(e))}</div></div>
    <label for="cond">Condition</label><select id="cond">${options(CONDITIONS, e.condition)}</select>
    <label for="qty">Quantity</label>${stepper(e.qty)}
    <label for="folder">Folder</label><select id="folder">${options(state.folders, e.folder)}</select>
    <p><a class="box" href="#/card/${esc(e.id)}">View card, or add another finish</a></p>
    <button id="remove">Remove from collection</button>`;
  view.querySelector('#cond').onchange = ev => { e.condition = ev.target.value; save(); document.getElementById('value').textContent = money(unit(e)); };
  view.querySelector('#qty').onchange = ev => { e.qty = Math.min(999, Math.max(1, Math.floor(+ev.target.value) || 1)); ev.target.value = e.qty; save(); };
  view.querySelector('#folder').onchange = ev => { e.folder = ev.target.value; save(); };
  onStepper();
  view.querySelector('#remove').onclick = () => {
    if (!confirm('Remove this card?')) return;
    state.cards = state.cards.filter(x => x !== e);
    save();
    location.hash = '#/collection';
  };
}

const filters = { folder: 'All', sort: 'Newest', text: '' };
const SORTS = { Newest: (a, b) => b.added - a.added, Value: (a, b) => (unit(b) || 0) * b.qty - (unit(a) || 0) * a.qty,
  Name: (a, b) => a.name.localeCompare(b.name), Set: (a, b) => a.set.localeCompare(b.set) || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }) };
function collection() {
  if (filters.folder !== 'All' && !state.folders.includes(filters.folder)) filters.folder = 'All';
  view.innerHTML = `<h1>Collection</h1>
    ${chips('folder', ['All', ...state.folders].map(f => [f, f]), filters.folder)}
    <label for="text">Filter</label><input id="text" value="${esc(filters.text)}" placeholder="Name or set">
    <label for="sort">Sort by</label><select id="sort">${options(Object.keys(SORTS), filters.sort)}</select>
    <div id="list"></div>
    <h2>Folders</h2><div class="row"><input id="newFolder" placeholder="New folder name"><button id="addFolder">Add folder</button></div>
    <label></label><button id="delFolder">Delete selected folder</button>
    <h2>Wishlist</h2>${state.wishlist.length ? `<div class="grid">${state.wishlist.map(c => gridCard(c)).join('')}</div>` : '<div class="dim">Empty</div>'}
    <h2>Export</h2><button id="csv">Export CSV</button>`;
  const draw = () => {
    const t = filters.text.toLowerCase();
    const list = state.cards.filter(e => (filters.folder === 'All' || e.folder === filters.folder) && (e.name + ' ' + e.set).toLowerCase().includes(t)).sort(SORTS[filters.sort]);
    document.getElementById('list').innerHTML = `<div class="dim">${money(total(list))} in this view</div>` + list.map(entryRow).join('');
  };
  draw();
  onChips('folder', v => { filters.folder = v; draw(); });
  view.querySelector('#text').oninput = ev => { filters.text = ev.target.value; draw(); };
  view.querySelector('#sort').onchange = ev => { filters.sort = ev.target.value; draw(); };
  view.querySelector('#addFolder').onclick = () => {
    const name = document.getElementById('newFolder').value.trim();
    if (!name || name === 'All' || state.folders.includes(name)) return toast('Choose a new name');
    state.folders.push(name); save(); collection();
  };
  view.querySelector('#delFolder').onclick = () => {
    const name = filters.folder;
    if (name === 'All' || state.folders.length === 1) return toast('Select a folder, and keep at least one');
    if (!confirm(`Delete "${name}"? Its cards move to another folder.`)) return;
    state.folders = state.folders.filter(f => f !== name);
    state.cards.forEach(e => { if (e.folder === name) e.folder = state.folders[0]; });
    save(); collection();
  };
  view.querySelector('#csv').onclick = () => {
    const head = ['Name', 'Set', 'Number', 'Rarity', 'Finish', 'Condition', 'Language', 'Quantity', 'Folder', 'Value EUR', 'Value USD'];
    const rows = state.cards.map(e => [e.name, e.set, e.number, e.rarity, e.finish, e.condition, e.language, e.qty, e.folder,
      unit(e, 'eur')?.toFixed(2), unit(e, 'usd')?.toFixed(2)]);
    download('cards.csv', [head, ...rows].map(r => r.map(csvCell).join(',')).join('\n'), 'text/csv');
  };
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function databaseNotice(added) {
  document.getElementById('dbnotice')?.remove();
  const box = document.createElement('div');
  box.id = 'dbnotice';
  box.setAttribute('role', 'status');
  box.innerHTML = `<b>Card database updated</b><div>${added ? `${added} new card${added === 1 ? '' : 's'} can now be scanned.` : 'Card details were refreshed.'}</div><button class="main">OK</button>`;
  box.querySelector('button').onclick = () => box.remove();
  document.body.appendChild(box);
}

// Picture matching runs in a worker; scanned cards wait here until you add them.
const SURE = { score: 0.68, margin: 0.05, empty: 0.5 };
let matcher = null, waiting = null, jobs = 0, scanned = [];

function getMatcher(status) {
  if (!matcher) matcher = new Promise((ok, fail) => {
    const worker = new Worker('matcher-worker.js');
    worker.onmessage = ({ data }) => {
      if (data.updated) databaseNotice(data.added);
      else if (data.ready) ok(worker);
      else if (data.failed) { worker.terminate(); matcher = null; fail(new Error(data.failed)); }
      else if (waiting && waiting.job === data.job) waiting.done(data);
    };
    worker.onerror = () => { worker.terminate(); matcher = null; fail(new Error('Scanner could not start')); };
  });
  return matcher;
}

// The whole camera frame (or photo) goes to the worker, which finds the card in it.
async function ask(worker, source, width, height) {
  const scale = Math.sqrt(300000 / (width * height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height).data;
  // where the card would be if it were held in the middle
  const area = cardArea(canvas.width, canvas.height);
  const guide = [area.x + area.w * 0.08, area.y + area.h * 0.08, area.w * 0.84, area.h * 0.84];
  const job = ++jobs;
  const answer = new Promise(done => { waiting = { job, done }; });
  worker.postMessage({ job, pixels, width: canvas.width, height: canvas.height, guide }, [pixels.buffer]);
  const { found, box } = await answer;
  // the box as fractions of the source picture
  return { found, box: box && [box[0] / canvas.width, box[1] / canvas.height, box[2] / canvas.width, box[3] / canvas.height] };
}
const margin = found => found[0].score - (found.find(f => f.name !== found[0].name)?.score || 0);

async function scan(alive) {
  view.innerHTML = `<div class="finder"><video id="video" playsinline muted></video><div class="outline"></div></div>
    <div class="dim center">Show the card anywhere in the picture, roughly upright.</div>
    <div class="status" id="status" aria-live="polite">Starting camera…</div>
    <div class="row"><button id="torch" hidden>Light</button><button id="zoom" hidden></button></div>
    <div id="tray"></div>
    <div id="results"></div>
    <form class="row" id="typed"><input id="num" placeholder="Or type the number, e.g. 029/086" autocomplete="off" enterkeyhint="search"><button>Find</button></form>
    <label class="filebtn">Use a photo instead<input type="file" id="photo" accept="image/*"></label>`;
  const $ = id => view.querySelector('#' + id);
  const video = $('video'), finder = view.querySelector('.finder');
  const status = text => { if (alive()) $('status').textContent = text; };

  function drawTray() {
    if (!alive()) return;
    $('tray').innerHTML = !scanned.length ? '' : scanned.map((item, i) => {
      const { card, finishes, finish } = item;
      const value = card && estimate(basePrice(card, finish, cur(), state.rate), state.settings.condition, state.settings.percent);
      return `<div class="scanned box">
        ${item.image ? `<a href="#/card/${esc(item.id)}"><img alt="" src="${esc(item.image)}/low.webp"></a>` : '<div></div>'}
        <div><b>${esc(item.name)}</b> <span class="dim">#${esc(item.number)}${card ? ' · ' + esc(card.set.name) : ''}</span>
          ${finishes ? `<select data-finish="${i}">${finishes.map(f => `<option value="${esc(f.key)}" ${f === finish ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}</select>` : '<div class="dim">Loading…</div>'}
          <div>${card ? money(value) : ''} ${item.others.length ? `<button type="button" data-other="${i}">Wrong card?</button>` : ''}</div></div>
        <button type="button" data-drop="${i}" aria-label="Remove">✕</button></div>`;
    }).join('') + `<button type="button" class="main" id="all">Add ${scanned.length} to collection</button>`;
  }
  async function fill(item) {
    try {
      const [card] = await Promise.all([api('/cards/' + encodeURIComponent(item.id)), loadExtras()]);
      item.card = card; item.finishes = allFinishes(card); item.finish = item.finishes[0];
      drawTray();
    } catch { status('Could not load the card details. Check your connection.'); }
  }
  function take(found) {
    const [best, ...rest] = found;
    const item = { id: best.id, name: best.name, number: best.number, image: best.image ? 'https://assets.tcgdex.net/en/' + best.image : '',
      others: rest.filter(f => f.score > best.score - 0.08) };
    scanned.unshift(item);
    buzz(60);
    finder.classList.add('hit'); setTimeout(() => finder.classList.remove('hit'), 500);
    status(`${best.name} #${best.number}. Show the next card.`);
    drawTray(); fill(item);
    return item;
  }
  $('tray').onchange = ev => {
    const item = scanned[ev.target.dataset.finish];
    if (item) { item.finish = item.finishes.find(f => f.key === ev.target.value); drawTray(); }
  };
  $('tray').onclick = ev => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.id === 'all') {
      const ready = scanned.filter(x => x.card);
      ready.forEach(x => addEntry(x.card, x.finish, state.settings.condition, 1, state.folders[0]));
      scanned = scanned.filter(x => !x.card);
      save(); buzz(40); toast(`${ready.length} added`);
    } else if (t.dataset.drop) scanned.splice(+t.dataset.drop, 1);
    else if (t.dataset.other) {
      const item = scanned[+t.dataset.other];
      $('results').innerHTML = `<p>Tap the right one:</p><div class="grid">${item.others.map(f => `<a data-pick="${esc(f.id)}" data-for="${+t.dataset.other}">${f.image ? `<img alt="" src="https://assets.tcgdex.net/en/${esc(f.image)}/low.webp">` : '<div class="ph"></div>'}${esc(f.name)} #${esc(f.number)}</a>`).join('')}</div>`;
      $('results').scrollIntoView({ block: 'nearest' });
    }
    drawTray();
  };
  $('results').onclick = ev => {
    const t = ev.target.closest('[data-pick]');
    if (!t) return;
    const item = scanned[+t.dataset.for], other = item && item.others.find(f => f.id === t.dataset.pick);
    if (!other) return;
    Object.assign(item, { id: other.id, name: other.name, number: other.number, image: other.image ? 'https://assets.tcgdex.net/en/' + other.image : '', card: null, finishes: null });
    $('results').innerHTML = '';
    drawTray(); fill(item);
  };

  // Moves the yellow outline onto the card. The video is cropped to fill the frame, so convert.
  function follow(box) {
    const outline = view.querySelector('.outline');
    if (!box) { outline.removeAttribute('style'); return; }
    const fw = finder.clientWidth, fh = finder.clientHeight, vw = video.videoWidth, vh = video.videoHeight;
    const scale = Math.max(fw / vw, fh / vh), left = (fw - vw * scale) / 2, top = (fh - vh * scale) / 2;
    Object.assign(outline.style, { inset: 'auto', left: left + box[0] * vw * scale + 'px', top: top + box[1] * vh * scale + 'px',
      width: box[2] * vw * scale + 'px', height: box[3] * vh * scale + 'px' });
  }
  async function loop(worker) {
    const mine = ++scanRun;
    let previous = '', last = '', away = 0, misses = 0;
    while (alive() && mine === scanRun) {
      if (video.videoWidth) {
        const { found, box } = await ask(worker, video, video.videoWidth, video.videoHeight);
        if (mine !== scanRun || !alive()) return;
        follow(box && found[0]?.score >= SURE.empty ? box : null);
        const top = found[0];
        const sure = top && top.score >= SURE.score && margin(found) >= SURE.margin;
        // the same card counts again only after it has left the picture
        if (!top || top.score < SURE.empty) { if (++away > 3) last = ''; } else away = 0;
        if (sure && top.id === previous && top.id !== last) { take(found); last = top.id; misses = 0; }
        else if (!sure && ++misses === 25) status('Hold the card upright and fully in view, and avoid glare.');
        previous = sure ? top.id : '';
      }
      await new Promise(ok => setTimeout(ok, 90));
    }
  }

  $('photo').onchange = async ev => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    const resume = ++scanRun; // pause live matching
    status('Reading the photo…');
    try {
      const [worker, image] = await Promise.all([getMatcher(), createImageBitmap(file)]);
      let best = null;
      best = (await ask(worker, image, image.width, image.height)).found;
      if (resume !== scanRun || !alive()) return;
      if (best[0] && best[0].score >= SURE.score) take(best);
      else status('Not recognised. Fill the photo with the card, or type the number.');
    } catch { status('Could not read that photo, or there is no connection.'); }
    if (alive() && camera) getMatcher().then(loop);
  };
  $('typed').onsubmit = async ev => {
    ev.preventDefault();
    const text = $('num').value.trim();
    if (!text) return;
    try {
      const found = await findCards(text);
      if (!alive()) return;
      $('results').innerHTML = found.length ? `<div class="grid">${found.slice(0, 30).map(c => gridCard(c)).join('')}</div>` : '<p>No card with that number.</p>';
      $('results').scrollIntoView({ block: 'nearest' });
    } catch { status('The card database could not be reached.'); }
  };
  drawTray();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (!alive()) return stream.getTracks().forEach(t => t.stop());
    camera = stream;
    video.srcObject = stream;
    await video.play();
  } catch {
    status('No camera access. Allow the camera for this page, or use a photo.');
    return;
  }
  const track = camera.getVideoTracks()[0];
  if (track.getCapabilities?.().torch) {
    let on = false;
    $('torch').hidden = false;
    $('torch').onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); };
  }
  // Keep refocusing, and zoom in so the card can be held far enough to be sharp.
  const caps = track.getCapabilities?.() || {};
  const set = what => track.applyConstraints({ advanced: [what] }).catch(() => {});
  if (caps.focusMode?.includes('continuous')) set({ focusMode: 'continuous' });
  if (caps.zoom?.max >= 1.5) {
    const levels = [2, 3, 1].filter(z => z >= caps.zoom.min && z <= caps.zoom.max);
    let level = 0;
    const zoom = () => { set({ zoom: levels[level] }); $('zoom').textContent = `Zoom ${levels[level]}x`; };
    $('zoom').hidden = false;
    $('zoom').onclick = () => { level = (level + 1) % levels.length; zoom(); };
    zoom();
  }
  video.onclick = async () => {
    if (caps.focusMode?.includes('single-shot')) await set({ focusMode: 'single-shot' });
    setTimeout(() => set({ focusMode: 'continuous' }), 1500);
  };
  status('Getting the card pictures ready (about 10 MB, first time only)…');
  try {
    const worker = await getMatcher();
    if (!alive()) return;
    status('Show a card to the camera.');
    loop(worker);
  } catch { status('The scanner could not load. Check your connection, or type the number.'); }
}

function validBackup(d) {
  return d && Array.isArray(d.cards) && Array.isArray(d.folders) && d.folders.length && Array.isArray(d.wishlist) && Array.isArray(d.history) && d.settings &&
    d.cards.every(e => e && typeof e.name === 'string' && typeof e.set === 'string' && e.price && Number.isFinite(e.qty));
}
function settings() {
  const s = state.settings;
  view.innerHTML = `<h1>Settings</h1>
    <label>Price source</label>${chips('currency', [['eur', 'Cardmarket (€)'], ['usd', 'TCGplayer ($)']], s.currency)}
    <label for="cond">Default condition</label><select id="cond">${options(CONDITIONS, s.condition)}</select>
    <h2>Condition percentages</h2><div class="dim">Share of the market price. These are estimates you can change.</div>
    ${CONDITIONS.map((c, i) => `<div class="row"><label class="grow" for="p${i}">${c}</label><input style="width:90px" id="p${i}" data-c="${c}" type="number" min="0" max="300" value="${s.percent[c]}"></div>`).join('')}
    <label></label><button id="reset">Reset percentages</button>
    <h2>App</h2><div class="dim">Version ${APP_VERSION}</div><button id="check">Check for updates</button>
    <h2>Prices</h2><button id="update">Update prices now</button>
    <h2>Backup</h2><button id="backup">Save backup file</button>
    <label for="file">Restore from a backup file (replaces your collection)</label><input type="file" id="file" accept=".json">`;
  onChips('currency', v => { s.currency = v; save(); });
  view.querySelector('#cond').onchange = ev => { s.condition = ev.target.value; save(); };
  view.querySelectorAll('[data-c]').forEach(input => input.onchange = () => {
    const n = Number(input.value);
    s.percent[input.dataset.c] = input.value !== '' && n >= 0 && n <= 300 ? n : DEFAULT_PERCENT[input.dataset.c];
    input.value = s.percent[input.dataset.c];
    save();
  });
  view.querySelector('#reset').onclick = () => { s.percent = { ...DEFAULT_PERCENT }; save(); settings(); };
  view.querySelector('#check').onclick = () => checkUpdate(true);
  view.querySelector('#update').onclick = async () => { toast('Updating…'); const failed = await refresh(true); toast(failed ? `${failed} could not update` : 'Prices updated'); };
  view.querySelector('#backup').onclick = () => download('cardscannerpk-backup.json', JSON.stringify(state), 'application/json');
  view.querySelector('#file').onchange = async ev => {
    try {
      const data = JSON.parse(await ev.target.files[0].text());
      if (!validBackup(data)) throw new Error();
      if (!confirm('Replace your collection with this backup?')) return;
      data.cards.forEach(e => { e.uid = String(e.uid); e.qty = Math.max(1, Math.floor(e.qty)); });
      state = { ...blank(), ...data, settings: { ...blank().settings, ...data.settings, percent: { ...DEFAULT_PERCENT, ...data.settings.percent } } };
      save(); toast('Restored'); settings();
    } catch { toast('That is not a valid backup'); }
  };
}

// ---------- router ----------
const routes = { home, search, sets, set: setPage, card: cardPage, entry: entryPage, scan, collection, settings };
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const TABS = [['home', 'Home', '#38bdf8', 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5'],
  ['search', 'Search', '#c084fc', 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5'],
  ['scan', 'Scan', '#ffcb3d', 'M4 8V5h4M16 5h4v3M20 16v3h-4M8 19H4v-3M7 12h10'],
  ['collection', 'Collection', '#4ade80', 'M3 6h7l2 2h9v11H3z'],
  ['settings', 'Settings', '#fb7185', 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6']];
let visit = 0;
async function render() {
  const [, name = 'home', ...rest] = location.hash.split('/');
  stopCamera();
  const mine = ++visit, alive = () => mine === visit;
  const tab = { sets: 'search', set: 'search', card: 'search', entry: 'collection' }[name] || name;
  document.getElementById('nav').innerHTML = TABS.map(([id, label, hue, path]) => `<a href="#/${id}" class="${id === tab ? 'on' : ''} t-${id}" style="--hue:${hue}"><span>${icon(path)}</span>${label}</a>`).join('');
  document.body.style.setProperty('--page', (TABS.find(t => t[0] === tab) || TABS[0])[2]);
  view.classList.remove('enter'); void view.offsetWidth; view.classList.add('enter');
  window.scrollTo(0, 0);
  try { await (routes[name] || home)(alive, decodeURIComponent(rest.join('/'))); }
  catch { if (alive()) view.innerHTML = '<div class="box">Could not load this. Check your connection and try again.</div>'; }
}

(async () => {
  try {
    db = await openDb();
    const saved = await load();
    if (saved) state = saved;
  } catch { toast('Storage is unavailable, changes will not be kept'); }
  // New cards arrive by themselves: check now and whenever the app comes back to the front.
  const checkCards = () => getMatcher().then(w => w.postMessage({ refresh: true })).catch(() => {});
  setTimeout(checkCards, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkCards(); });
  window.onhashchange = render;
  document.addEventListener('visibilitychange', () => {
    if (location.hash !== '#/scan') return;
    if (document.hidden) stopCamera(); else render();
  });
  await render();
  if (state.cards.length) { await refresh(false); if (['', '#/home'].includes(location.hash)) home(); }
  navigator.storage?.persist?.();
  navigator.serviceWorker?.register('sw.js').catch(() => {});
})();
