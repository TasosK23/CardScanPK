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
const chips = (name, items, chosen) => `<div class="chips choices pills" data-group="${name}">${items.map(([v, label]) =>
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
    <label>Finish</label><div id="finishes"></div>
    <label>Condition</label><div id="conditions"></div>
    <div class="box"><div class="dim">Estimated value of one copy</div><div class="big" id="value"></div><div class="dim" id="source"></div></div>
    <label for="qty">Quantity</label>${stepper(1)}
    <label>Save to</label><div id="folder"></div>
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
  let folder = startFolder();
  folderPicker(view.querySelector('#folder'), folder, v => { folder = v; });
  const drawChoices = () => {
    view.querySelector('#finishes').innerHTML = finishPicker(finishes, chosen());
    view.querySelector('#conditions').innerHTML = conditionPicker(pick.condition);
  };
  view.querySelector('#finishes').onclick = ev => { const b = ev.target.closest('button'); if (b) { pick.finish = b.dataset.finish; drawChoices(); show(); } };
  view.querySelector('#conditions').onclick = ev => { const b = ev.target.closest('button'); if (b) { pick.condition = b.dataset.cond; drawChoices(); show(); } };
  drawChoices();
  show();
  document.getElementById('add').onclick = () => {
    const finish = chosen();
    const label = finish.label;
    const qty = Math.min(999, Math.max(1, Math.floor(+document.getElementById('qty').value) || 1));
    state.settings.folder = folder;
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
    <label>Condition</label><div id="cond"></div>
    <label for="qty">Quantity</label>${stepper(e.qty)}
    <label>Folder</label><div id="folder"></div>
    <p><a class="box" href="#/card/${esc(e.id)}">View card, or add another finish</a></p>
    <button id="remove">Remove from collection</button>`;
  const cond = view.querySelector('#cond');
  cond.innerHTML = conditionPicker(e.condition);
  cond.onclick = ev => { const b = ev.target.closest('button'); if (b) { e.condition = b.dataset.cond; save(); cond.innerHTML = conditionPicker(e.condition); document.getElementById('value').textContent = money(unit(e)); } };
  view.querySelector('#qty').onchange = ev => { e.qty = Math.min(999, Math.max(1, Math.floor(+ev.target.value) || 1)); ev.target.value = e.qty; save(); };
  folderPicker(view.querySelector('#folder'), e.folder, v => { e.folder = v; save(); });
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
  if (!['All', ''].includes(filters.folder) && !state.folders.includes(filters.folder)) filters.folder = 'All';
  view.innerHTML = `<h1>Collection</h1>
    ${chips('folder', [['All', 'All'], ['', 'No folder'], ...state.folders.map(f => [f, f])], filters.folder)}
    <label for="text">Filter</label><input id="text" value="${esc(filters.text)}" placeholder="Name or set">
    <label>Sort by</label>${chips('sort', Object.keys(SORTS).map(k => [k, k]), filters.sort)}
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
  onChips('sort', v => { filters.sort = v; draw(); });
  view.querySelector('#addFolder').onclick = () => {
    const name = document.getElementById('newFolder').value.trim();
    if (!name || name === 'All' || state.folders.includes(name)) return toast('Choose a new name');
    state.folders.push(name); save(); collection();
  };
  view.querySelector('#delFolder').onclick = () => {
    const name = filters.folder;
    if (name === 'All' || !name) return toast('Select a folder first');
    if (!confirm(`Delete "${name}"? Its cards stay, with no folder.`)) return;
    state.folders = state.folders.filter(f => f !== name);
    state.cards.forEach(e => { if (e.folder === name) e.folder = ''; });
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
// A card counts when its outline is seen and it matches the same picture `frames` times within the last
// `window` pictures (glare flickers, so they need not be in a row). Without an outline the match has to be far stronger (`blind`).
// A weaker match must also be clearly ahead of the next card (`clear`); a `strong` one needs less of a lead.
const SURE = { score: 0.72, blind: 0.84, strong: 0.8, margin: 0.05, clear: 0.1, empty: 0.58, frames: 3, window: 6, maybe: 0.62 };
const fits = ({ found, outline }) => !!found[0] && found[0].score >= (outline ? SURE.score : SURE.blind) 
  && margin(found) >= (found[0].score >= SURE.strong ? SURE.margin : SURE.clear);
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
// `tilt` turns the picture before matching, for a card held at an angle.
async function ask(worker, source, width, height, tilt = 0) {
  const scale = Math.sqrt(300000 / (width * height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.translate(canvas.width / 2, canvas.height / 2);
  g.rotate(tilt * Math.PI / 180);
  g.drawImage(source, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height).data;
  // where the card would be if it were held in the middle
  const area = cardArea(canvas.width, canvas.height);
  const guide = [area.x + area.w * 0.08, area.y + area.h * 0.08, area.w * 0.84, area.h * 0.84];
  const job = ++jobs;
  const answer = new Promise(done => { waiting = { job, done }; });
  worker.postMessage({ job, pixels, width: canvas.width, height: canvas.height, guide }, [pixels.buffer]);
  const { found, box, outline } = await answer;
  if (!box) return { found, box: null, outline: false };
  // turn the outline's middle back, then give it as fractions of the source picture
  const [x, y, w, h] = box, turn = -tilt * Math.PI / 180;
  const dx = x + w / 2 - canvas.width / 2, dy = y + h / 2 - canvas.height / 2;
  const left = canvas.width / 2 + dx * Math.cos(turn) - dy * Math.sin(turn) - w / 2;
  const top = canvas.height / 2 + dx * Math.sin(turn) + dy * Math.cos(turn) - h / 2;
  return { found, outline, box: [left / canvas.width, top / canvas.height, w / canvas.width, h / canvas.height] };
}
// Tried in turn while unsure; the one that works is kept.
const TILTS = [0, 9, -9];
const margin = found => found[0].score - (found.find(f => f.name !== found[0].name)?.score || 0);

// ---------- scanning ----------
let scanMode = 'single', current = null, lastSeen = '';
const picture = path => path ? 'https://assets.tcgdex.net/en/' + path : '';

// "No folder" is an empty string. `draft` chips let you make a new folder on the spot.
function folderPicker(box, chosen, onPick) {
  const draw = (selected, adding) => {
    box.innerHTML = `<div class="choices folders">${[['', 'No folder'], ...state.folders.map(f => [f, f])].map(([v, label]) =>
      `<button type="button" data-f="${esc(v)}" class="${v === selected ? 'on' : ''}">${esc(label)}</button>`).join('')}
      <button type="button" data-new>+ New</button></div>
      ${adding ? '<div class="row newfolder"><input placeholder="Folder name" maxlength="40"><button type="button" data-make>Create</button></div>' : ''}`;
    box.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      ev.stopPropagation(); // the picker redraws itself; the screen around it must not react
      if (b.hasAttribute('data-new')) { draw(selected, true); box.querySelector('input').focus(); return; }
      if (b.hasAttribute('data-make')) {
        const name = box.querySelector('input').value.trim();
        if (!name || name === 'All' || name === 'No folder') return toast('Choose another name');
        if (!state.folders.includes(name)) { state.folders.push(name); save(); }
        onPick(name); return draw(name);
      }
      onPick(b.dataset.f); draw(b.dataset.f);
    };
  };
  draw(chosen);
}
const startFolder = () => state.folders.includes(state.settings.folder) ? state.settings.folder : '';

// "Cosmos Holo (Blister Exclusives, Holofoil)" -> name "Cosmos Holo", source "Blister Exclusives".
function finishParts(label) {
  const m = label.match(/^(.*?) \((.*)\)(.*)$/);
  return m ? [m[1], m[2].replace(/(^|, )Holofoil$/, '') + m[3]] : [label, ''];
}

// Every finish visible at once. The card's own set first, other releases clearly apart.
function finishPicker(finishes, chosen) {
  const button = f => {
    const [name, source] = finishParts(f.label);
    return `<button type="button" data-finish="${esc(f.key)}" class="${f === chosen ? 'on' : ''}">${esc(name)}${source ? `<small>${esc(source)}</small>` : ''}</button>`;
  };
  const own = finishes.filter(f => !f.extra || !/\(/.test(f.label)), other = finishes.filter(f => !own.includes(f));
  return `<div class="choices">${own.map(button).join('')}</div>${other.length ? `<div class="sub">Other releases</div><div class="choices">${other.map(button).join('')}</div>` : ''}`;
}
const conditionPicker = chosen => `<div class="choices conditions">${CONDITIONS.map(c =>
  `<button type="button" data-cond="${esc(c)}" class="${c === chosen ? 'on' : ''}" style="--hue:${HUES[c]}">${esc(c)}</button>`).join('')}</div>`;
const worth = item => item.card ? estimate(basePrice(item.card, item.finish, cur(), state.rate), item.condition, state.settings.percent) : null;

async function fill(item) {
  try {
    const [card] = await Promise.all([api('/cards/' + encodeURIComponent(item.id)), loadExtras()]);
    item.card = card; item.finishes = allFinishes(card); item.finish = item.finishes[0]; item.failed = false;
  } catch { item.failed = true; }
}
const makeItem = best => ({ id: best.id, name: best.name, number: best.number, image: best.image || '',
  condition: state.settings.condition, qty: 1, others: [] });

// Camera: the main back camera at high resolution, continuous focus, never zoomed.
async function openCamera() {
  const want = id => ({ video: { ...(id ? { deviceId: { exact: id } } : { facingMode: 'environment' }), width: { ideal: 2560 }, height: { ideal: 1440 } } });
  let stream;
  const saved = state.settings.camera;
  try { stream = await navigator.mediaDevices.getUserMedia(want(saved)); }
  catch (err) { if (!saved) throw err; stream = await navigator.mediaDevices.getUserMedia(want()); }
  if (!saved) {
    // Phones have several back cameras; some cannot focus. The main one is numbered lowest.
    const index = d => Number(d.label.match(/camera2? (\d+)/)?.[1] ?? 99);
    const main = (await navigator.mediaDevices.enumerateDevices())
      .filter(d => d.kind === 'videoinput' && /back|rear/i.test(d.label)).sort((a, b) => index(a) - index(b))[0];
    if (main && main.deviceId !== stream.getVideoTracks()[0].getSettings().deviceId) {
      stream.getTracks().forEach(t => t.stop());
      try { stream = await navigator.mediaDevices.getUserMedia(want(main.deviceId)); }
      catch { stream = await navigator.mediaDevices.getUserMedia(want()); }
    }
  }
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() || {};
  const set = what => track.applyConstraints({ advanced: [what] }).catch(() => {});
  if (caps.focusMode?.includes('continuous')) await set({ focusMode: 'continuous' });
  if (caps.zoom) await set({ zoom: Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1)) });
  return { stream, track, caps, set };
}

async function scan(alive) {
  view.innerHTML = `<div class="scanbar">
      <div class="seg"><button type="button" data-mode="single">Single</button><button type="button" data-mode="bulk">Bulk</button></div>
      <button type="button" id="torch" hidden>Light</button><button type="button" id="keys">Number</button>
      <label class="tool">Photo<input type="file" id="photo" accept="image/*"></label></div>
    <div class="stage"><div class="finder"><video id="video" playsinline muted></video><div class="outline"></div></div>
      <div class="status" id="status" aria-live="polite">Starting camera…</div>
      <div class="guess" id="guess" hidden></div>
      <div class="strip" id="strip"></div>
      <div class="sheet" id="sheet" hidden></div></div>`;
  const $ = id => view.querySelector('#' + id);
  const video = $('video'), finder = view.querySelector('.finder'), sheet = $('sheet');
  const status = text => { if (alive()) $('status').textContent = text; };
  let ready = null;

  const close = () => { current = null; sheet.hidden = true; sheet.onclick = null; drawStrip(); resume(); };
  const open = html => { scanRun++; $('guess').hidden = true; sheet.hidden = false; sheet.onclick = null; sheet.innerHTML = html; };
  const resume = () => { if (alive() && ready && sheet.hidden) loop(ready); };

  function drawStrip() {
    if (!alive()) return;
    view.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === scanMode));
    $('strip').innerHTML = !scanned.length ? '' : `<div class="thumbs">${scanned.slice(0, 5).map(x => x.image ? `<img alt="${esc(x.name)}" src="${esc(picture(x.image))}/low.webp">` : '<span></span>').join('')}</div>
      <button type="button" class="main" id="done">Done · ${scanned.length}</button>`;
  }
  $('strip').onclick = ev => { if (ev.target.closest('#done')) review(); };

  // One screen for one card: picture, value, finish, condition and (single mode) folder.
  function editor(item, fromList) {
    current = fromList ? null : item;
    let folder = startFolder();
    const draw = () => {
      if (!alive() || sheet.hidden) return;
      const value = worth(item);
      sheet.innerHTML = `<div class="head">${item.image ? `<img alt="${esc(item.name)}" src="${esc(picture(item.image))}/high.webp">` : ''}
          <div class="grow"><b>${esc(item.name)}</b><div class="dim">${item.card ? esc(item.card.set.name) + ' · ' : ''}#${esc(item.number)}</div>
            <div class="big">${item.card ? money(value) : '…'}</div>
            ${item.others.length ? `<button type="button" class="link${item.twins ? ' warn' : ''}" data-act="wrong">${item.twins ? 'Same art in other sets. Check the number' : 'Wrong card?'}</button>` : ''}</div></div>
        <div class="body">${item.finishes ? `<div class="sub">Finish</div>${finishPicker(item.finishes, item.finish)}<div class="sub">Condition</div>${conditionPicker(item.condition)}`
          : item.failed ? '<p>Could not load this card. Check your connection.</p><button type="button" data-act="retry">Try again</button>' : '<p class="center">Loading…</p>'}
          ${!fromList && item.finishes ? '<div class="sub">Save to</div><div id="where"></div>' : ''}</div>
        <div class="foot">${fromList ? '<button type="button" data-act="drop">Remove</button><button type="button" class="main" data-act="back">Done</button>'
          : `<button type="button" data-act="skip">Skip</button><button type="button" class="main" data-act="add" ${item.finishes ? '' : 'disabled'}>Add to collection</button>`}</div>`;
      const where = sheet.querySelector('#where');
      if (where) folderPicker(where, folder, v => { folder = v; });
      sheet.onclick = onClick;
    };
    const onClick = ev => {
      const b = ev.target.closest('button');
      if (!b || b.closest('#where')) return;
      if (b.dataset.finish) { item.finish = item.finishes.find(f => f.key === b.dataset.finish); buzz(15); }
      else if (b.dataset.cond) { item.condition = b.dataset.cond; buzz(15); }
      else if (b.dataset.act === 'retry') { item.failed = false; fill(item).then(draw); }
      else if (b.dataset.act === 'skip') return close();
      else if (b.dataset.act === 'back') return review();
      else if (b.dataset.act === 'drop') { scanned.splice(scanned.indexOf(item), 1); return scanned.length ? review() : close(); }
      else if (b.dataset.act === 'wrong') return wrong(item, fromList);
      else if (b.dataset.act === 'add') {
        addEntry(item.card, item.finish, item.condition, item.qty, folder);
        state.settings.folder = folder;
        save(); buzz(40); toast(folder ? `Added to ${folder}` : 'Added');
        return close();
      }
      draw();
    };
    open('');
    draw();
    if (!item.finishes) fill(item).then(draw);
  }

  function wrong(item, fromList) {
    open(`<div class="sub">Tap the right card</div><div class="body scroll"><div class="grid">${item.others.map(f => `<button type="button" class="pick" data-pick="${esc(f.id)}">${f.image ? `<img alt="" src="${esc(picture(f.image))}/low.webp">` : ''}${esc(f.name)} #${esc(f.number)}</button>`).join('')}</div></div>
      <div class="foot"><button type="button" data-act="back">Back</button></div>`);
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      const other = item.others.find(f => f.id === b.dataset.pick);
      if (other) Object.assign(item, { id: other.id, name: other.name, number: other.number, image: other.image || '', card: null, finishes: null, twins: false });
      editor(item, fromList);
    };
  }

  // Bulk mode: check the pile, choose where it goes, store it in one tap.
  function review() {
    let folder = startFolder();
    const sum = scanned.reduce((s, x) => s + (worth(x) || 0), 0);
    const loading = scanned.filter(x => !x.card && !x.failed);
    open(`<div class="head"><div class="grow"><b>${scanned.length} card${scanned.length === 1 ? '' : 's'} scanned</b><div class="big">${money(sum)}</div></div></div>
      <div class="body scroll">${scanned.map((x, i) => `<button type="button" class="line" data-row="${i}">
        ${x.image ? `<img alt="" src="${esc(picture(x.image))}/low.webp">` : '<span></span>'}
        <span class="grow"><b>${esc(x.name)}</b> <span class="dim">#${esc(x.number)}</span>${x.twins ? ' <span class="warn">check set</span>' : ''}
          ${x.finish ? `<span class="what">${esc(finishParts(x.finish.label)[0])}</span><span class="dim">${esc([x.condition, finishParts(x.finish.label)[1]].filter(Boolean).join(' · '))}</span>`
            : `<span class="dim what">${x.failed ? 'Not loaded, tap to retry' : 'Loading…'}</span>`}</span>
        <b class="price">${x.card ? money(worth(x)) : ''}</b></button>`).join('')}</div>
      <div class="sub">Store in</div><div id="where"></div>
      <div class="foot"><button type="button" data-act="more">Scan more</button><button type="button" class="main" data-act="store" ${loading.length ? 'disabled' : ''}>Store ${scanned.length}</button></div>`);
    folderPicker(sheet.querySelector('#where'), folder, v => { folder = v; });
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b || b.closest('#where')) return;
      if (b.dataset.row) editor(scanned[+b.dataset.row], true);
      else if (b.dataset.act === 'more') close();
      else if (b.dataset.act === 'store') {
        const good = scanned.filter(x => x.card);
        good.forEach(x => addEntry(x.card, x.finish, x.condition, x.qty, folder));
        scanned = scanned.filter(x => !x.card);
        state.settings.folder = folder;
        save(); buzz(40); toast(`${good.length} stored${folder ? ' in ' + folder : ''}`);
        scanned.length ? review() : close();
      }
    };
    // refresh the totals once late cards arrive
    if (loading.length) Promise.all(loading.map(fill)).then(() => { if (alive() && !sheet.hidden && sheet.querySelector('[data-act="store"]')) review(); });
  }

  function take(found) {
    const [best, ...rest] = found;
    const item = makeItem(best);
    item.others = rest.filter(f => f.score > best.score - 0.08);
    item.twins = item.others.some(f => f.name === best.name && best.score - f.score <= 0.03);
    lastSeen = best.id;
    buzz(60);
    if (scanMode === 'single') return editor(item, false);
    scanned.unshift(item);
    fill(item);
    finder.classList.add('hit'); setTimeout(() => finder.classList.remove('hit'), 450);
    status(`${best.name} #${best.number} added. Next card.`);
    drawStrip();
  }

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
    let recent = [], away = 0, misses = 0, closest = [], opened = false, tilt = 0;
    // Nothing is shown on its own: guesses appear only if the person asks for them.
    const guess = view.querySelector('#guess');
    const offer = list => {
      if (opened && list.length) return;           // keep the open choices still while picking
      opened = false;
      closest = list;
      guess.hidden = !list.length;
      guess.className = 'guess ask';
      guess.innerHTML = list.length ? '<button type="button" data-act="show">Card not recognised? Show closest</button>' : '';
    };
    guess.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.act === 'show') {
        opened = true;
        guess.className = 'guess';
        guess.innerHTML = `<div class="sub">Tap your card</div><div class="options">${closest.map(f => `<button type="button" data-id="${esc(f.id)}">
          ${f.image ? `<img alt="" src="${esc(picture(f.image))}/low.webp">` : ''}<span>${esc(f.name)} #${esc(f.number)}</span></button>`).join('')}</div>
          <button type="button" data-act="none">None of these</button>`;
        return;
      }
      const pick = closest.find(f => f.id === b.dataset.id);
      recent = []; misses = 0; offer([]);
      if (pick) take([{ ...pick, score: 1 }]);
    };
    offer([]);
    while (alive() && mine === scanRun) {
      if (video.videoWidth) {
        const seen = await ask(worker, video, video.videoWidth, video.videoHeight, TILTS[tilt]);
        if (mine !== scanRun || !alive()) return;
        const { found, box } = seen, top = found[0];
        follow(seen.outline && top?.score >= SURE.score - 0.06 ? box : null);
        const sure = fits(seen);
        if (!sure) tilt = (tilt + 1) % TILTS.length;
        recent = [...recent, { sure: sure ? top.id : '', maybe: top?.score >= SURE.maybe ? found.slice(0, 3) : [] }].slice(-8);
        // the same card counts again only after it has left the picture
        if (!top || top.score < SURE.empty) { if (++away > 3) lastSeen = ''; } else away = 0;
        const agreed = sure && recent.slice(-SURE.window).filter(f => f.sure === top.id).length >= SURE.frames;
        if (agreed && top.id !== lastSeen) { recent = []; misses = 0; offer([]); take(found); }
        else {
          // Glare, a torch or plastic can keep the match short of certain: let the person choose instead.
          if (sure) misses = 0; else misses++;
          const seenOften = new Map();
          recent.forEach(f => f.maybe.forEach(card => {
            const x = seenOften.get(card.id) || { card, times: 0, total: 0 };
            x.times++; x.total += card.score;
            seenOften.set(card.id, x);
          }));
          const likely = [...seenOften.values()].filter(x => x.times >= 4 && x.card.id !== lastSeen)
            .sort((a, b) => b.total - a.total).slice(0, 3).map(x => x.card);
          if (likely.length && misses >= 12) offer(likely);
          else if (sure || !likely.length) offer([]);
        }
      }
      await new Promise(ok => setTimeout(ok, 90));
    }
  }

  view.querySelector('.seg').onclick = ev => {
    const mode = ev.target.dataset.mode;
    if (!mode || mode === scanMode) return;
    scanMode = mode;
    status(mode === 'bulk' ? 'Bulk: show cards one after another, then press Done.' : 'Show a card to the camera.');
    current = null; sheet.hidden = true; drawStrip(); resume();
  };
  $('keys').onclick = () => {
    open(`<form class="row" id="typed"><input id="num" placeholder="Card number, e.g. 029/086" autocomplete="off" enterkeyhint="search"><button>Find</button></form>
      <div class="body scroll" id="hits"></div><div class="foot"><button type="button" data-act="back">Back</button></div>`);
    let cards = [];
    sheet.querySelector('#typed').onsubmit = async ev => {
      ev.preventDefault();
      const text = sheet.querySelector('#num').value.trim(), hits = sheet.querySelector('#hits');
      if (!text) return;
      try {
        cards = (await findCards(text)).slice(0, 30);
        hits.innerHTML = cards.length ? `<div class="grid">${cards.map(c => `<button type="button" class="pick" data-pick="${esc(c.id)}">${c.image ? `<img alt="" src="${esc(c.image)}/low.webp">` : ''}${esc(c.name)} #${esc(c.localId)}</button>`).join('')}</div>` : '<p>No card with that number.</p>';
      } catch { hits.innerHTML = '<p>The card database could not be reached.</p>'; }
    };
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      const c = cards.find(x => x.id === b.dataset.pick);
      if (c) {
        sheet.hidden = true;
        take([{ id: c.id, name: c.name, number: c.localId, image: c.image ? c.image.split('/en/')[1] : '', score: 1 }]);
        if (scanMode === 'bulk') resume();
      } else if (b.dataset.act === 'back') close();
    };
  };
  $('photo').onchange = async ev => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    scanRun++; current = null; sheet.hidden = true;
    status('Reading the photo…');
    try {
      const [worker, image] = await Promise.all([getMatcher(), createImageBitmap(file)]);
      let found = [];
      for (const angle of TILTS) {
        const seen = await ask(worker, image, image.width, image.height, angle);
        if (seen.found[0] && (!found[0] || seen.found[0].score > found[0].score)) found = seen.found;
      }
      if (!alive()) return;
      if (found[0] && found[0].score >= SURE.score) take(found);
      else status('Not recognised. Try again closer, or use Number.');
    } catch { status('Could not read that photo, or there is no connection.'); }
    resume();
  };

  drawStrip();
  if (current && scanMode === 'single') editor(current, false);
  try {
    const cam = await openCamera();
    if (!alive()) return cam.stream.getTracks().forEach(t => t.stop());
    camera = cam.stream;
    video.srcObject = cam.stream;
    await video.play();
    if (cam.caps.torch) {
      let on = false;
      $('torch').hidden = false;
      $('torch').onclick = () => { on = !on; cam.set({ torch: on }); };
    }
    video.onclick = async () => {
      if (cam.caps.focusMode?.includes('single-shot')) await cam.set({ focusMode: 'single-shot' });
      setTimeout(() => cam.set({ focusMode: 'continuous' }), 1500);
    };
  } catch {
    status('No camera access. Allow the camera for this page, or use Photo or Number.');
  }
  status(camera ? 'Getting the card pictures ready…' : $('status').textContent);
  try {
    ready = await getMatcher();
    if (!alive() || !camera) return;
    status('Show a card to the camera.');
    resume();
  } catch { status('The scanner could not load. Check your connection, or use Number.'); }
}

function validBackup(d) {
  return d && Array.isArray(d.cards) && Array.isArray(d.folders) && Array.isArray(d.wishlist) && Array.isArray(d.history) && d.settings &&
    d.cards.every(e => e && typeof e.name === 'string' && typeof e.set === 'string' && e.price && Number.isFinite(e.qty));
}
function settings() {
  const s = state.settings;
  view.innerHTML = `<h1>Settings</h1>
    <label>Price source</label>${chips('currency', [['eur', 'Cardmarket (€)'], ['usd', 'TCGplayer ($)']], s.currency)}
    <label>Default condition</label><div id="cond"></div>
    <label>Scanner camera</label><div id="cam" class="choices"></div>
    <div class="dim">If scanning looks blurry, try another camera here.</div>
    <h2>Condition percentages</h2><div class="dim">Share of the market price. These are estimates you can change.</div>
    ${CONDITIONS.map((c, i) => `<div class="row"><label class="grow" for="p${i}">${c}</label><input style="width:90px" id="p${i}" data-c="${c}" type="number" min="0" max="300" value="${s.percent[c]}"></div>`).join('')}
    <label></label><button id="reset">Reset percentages</button>
    <h2>App</h2><div class="dim">Version ${APP_VERSION}</div><button id="check">Check for updates</button>
    <h2>Prices</h2><button id="update">Update prices now</button>
    <h2>Backup</h2><button id="backup">Save backup file</button>
    <label for="file">Restore from a backup file (replaces your collection)</label><input type="file" id="file" accept=".json">`;
  onChips('currency', v => { s.currency = v; save(); });
  const cond = view.querySelector('#cond');
  cond.innerHTML = conditionPicker(s.condition);
  cond.onclick = ev => { const b = ev.target.closest('button'); if (b) { s.condition = b.dataset.cond; save(); cond.innerHTML = conditionPicker(s.condition); } };
  const cam = view.querySelector('#cam');
  let cameras = [];
  const drawCameras = () => cam.innerHTML = [['', 'Automatic'], ...cameras.map(d => [d.deviceId, d.label])].map(([id, label]) =>
    `<button type="button" data-cam="${esc(id)}" class="${(s.camera || '') === id ? 'on' : ''}">${esc(label)}</button>`).join('');
  drawCameras();
  navigator.mediaDevices?.enumerateDevices().then(list => { cameras = list.filter(d => d.kind === 'videoinput' && d.label); drawCameras(); });
  cam.onclick = ev => { const b = ev.target.closest('button'); if (b) { s.camera = b.dataset.cam; save(); drawCameras(); } };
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
  view.classList.toggle('scanning', name === 'scan');
  document.body.classList.toggle('noscroll', name === 'scan');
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
