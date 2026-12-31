const API = 'https://api.tcgdex.net/v2/en';
const view = document.getElementById('view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const today = () => new Date().toLocaleDateString('sv');

// ---------- storage (IndexedDB, one record) ----------
const blank = () => ({ cards: [], purchases: [], wishlist: [], folders: ['My binder'], history: [],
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
const unit = (e, c = cur()) => e.grade ? psaPrice(e.tcg, e.grade, c) : estimate(e.price[c], e.condition, state.settings.percent);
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
  for (const id of new Set(state.cards.filter(e => e.grade).map(e => e.tcg))) await loadPsa(id);
  if (stale.length) save();
  return failed;
}

// ---------- release years (the year the card's set came out) ----------
const withYear = (name, setId) => state.years?.[setId] ? `${name} (${state.years[setId]})` : name;
// Fetches the years not known yet and remembers them. True if any were new.
async function loadYears(setIds) {
  const missing = [...new Set(setIds)].filter(id => id && !state.released?.[id]);
  let changed = false;
  await Promise.all(missing.map(async id => {
    try {
      const date = String((await api('/sets/' + encodeURIComponent(id))).releaseDate || '');
      if (/^\d{4}/.test(date)) { (state.released ||= {})[id] = date; (state.years ||= {})[id] = date.slice(0, 4); changed = true; }
    } catch { /* shown without a year until it can be fetched */ }
  }));
  if (changed) save();
  return changed;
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
function toast(text, action, run) {
  const el = document.getElementById('toast');
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = action;
    b.onclick = () => { el.style.display = 'none'; run(); };
    el.append(b);
  }
  el.style.display = 'flex';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.style.display = 'none', action ? 6000 : 2000);
}
// Takes a copy of the cards, so that a delete can be taken back.
function undoable(redraw) {
  const before = state.cards.map(e => ({ ...e }));
  return text => toast(text, 'Undo', () => { state.cards = before; save(); redraw(); });
}
// Back button and full-screen picture for the pages that show one card or one set.
const backButton = '<button type="button" class="back" data-back>‹ Back</button>';
function zoom(img) {
  if (!img) return;
  img.onclick = () => {
    const box = document.createElement('div');
    box.className = 'zoomed';
    box.innerHTML = `<img alt="${esc(img.alt)}" src="${esc(img.src)}">`;
    box.onclick = () => box.remove();
    document.body.append(box);
  };
}

function popup(title, text, buttons) {
  return new Promise(done => {
    const box = document.createElement('div');
    box.className = 'modal ask';
    box.innerHTML = `<div class="mbox" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2><p>${esc(text)}</p>
      ${buttons.map(([value, label, kind]) => `<button type="button" class="${kind || ''}" data-v="${esc(value)}">${esc(label)}</button>`).join('')}
      <button type="button" data-v="">Cancel</button></div>`;
    const close = value => { box.remove(); removeEventListener('hashchange', leave); done(value || null); };
    const leave = () => close(null);
    box.onclick = ev => { const b = ev.target.closest('button'); if (b) close(b.dataset.v); else if (ev.target === box) close(null); };
    addEventListener('hashchange', leave);
    document.body.appendChild(box);
  });
}
// Takes one copy, or all copies, of a saved card out of the collection. True if something was removed.
async function removeEntry(e) {
  const answer = await popup('Delete card?', `${e.name} #${e.number} · ${e.finish} · ${grading(e)}`,
    e.qty > 1 ? [['one', 'Delete 1 copy', 'danger'], ['all', `Delete all ${e.qty} copies`, 'danger']] : [['all', 'Delete', 'danger']]);
  if (!answer) return false;
  const offerUndo = undoable(render);
  if (answer === 'one') e.qty--; else state.cards = state.cards.filter(x => x !== e);
  save();
  offerUndo('Deleted');
  return true;
}
// The clean picture of a saved card. Cards the database has no picture for borrow TCGplayer's product photo.
function shot(e) {
  if (e.image) return e.image;
  const start = cardKey(e.name, e.number, ''), end = '|' + plain(e.set);
  const key = Object.keys(extras?.base || {}).find(k => k.startsWith(start) && k.endsWith(end));
  return key ? `https://tcgplayer-cdn.tcgplayer.com/product/${extras.base[key][0].id}_in_1000x1000.jpg` : '';
}
const when = e => filters.sort === 'Date added' ? new Date(e.added).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })
  : state.released?.[e.setId] ? new Date(state.released[e.setId].replace(/\//g, '-')).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : state.years?.[e.setId] || 'Year ?';
const tile = e => `<div class="tile" data-uid="${esc(e.uid)}"><span class="delmark"></span><a href="#/entry/${esc(e.uid)}">${shot(e) ? `<img loading="lazy" alt="${esc(e.name)}" src="${esc(art(shot(e), 'low'))}">` : '<div class="ph"></div>'}
  ${e.qty > 1 ? `<span class="count">×${e.qty}</span>` : ''}<span class="when">${esc(when(e))}</span><b>${esc(e.name)}</b>
  <span class="dim">${esc(e.set)} · ${esc(e.number)}<br>${esc(e.finish)} · ${esc(grading(e))}</span>
  <b>${money(unit(e) == null ? null : unit(e) * e.qty)}</b></a>
  <button type="button" data-del="${esc(e.uid)}">Delete</button></div>`;
const thumb = image => image ? `<img class="thumb" loading="lazy" alt="" src="${esc(art(image, 'low'))}">` : '<span class="thumb"></span>';
const entryRow = e => `<a class="box row" href="#/entry/${esc(e.uid)}">${thumb(shot(e))}
  <span class="grow"><b>${esc(e.name)}</b><br><span class="dim">${esc(withYear(e.set, e.setId))} · ${esc(e.number)}<br>${esc(e.finish)} · ${esc(grading(e))} · ×${e.qty}</span></span>
  <b>${money(unit(e) == null ? null : unit(e) * e.qty)}</b></a>`;
const gridCard = (c, missing) => `<a href="#/card/${esc(c.id)}" class="${missing ? 'missing' : ''}">
  ${c.image ? `<img loading="lazy" alt="" src="${esc(art(c.image, 'low'))}">` : '<div class="ph"></div>'}${esc(c.name)} #${esc(c.localId)}${c.setName ? `<span class="dim">${esc(c.setName)}</span>` : ''}</a>`;
const chips = (name, items, chosen) => `<div class="chips choices pills" data-group="${name}">${items.map(([v, label]) =>
  `<button type="button" data-v="${esc(v)}" class="${v === chosen ? 'on' : ''}" style="${HUES[v] ? '--hue:' + HUES[v] : ''}">${esc(label)}</button>`).join('')}</div>`;
// A drop-down in the app's own style. items: [value, label]
function dropdown(name, title, items, chosen) {
  const now = items.find(([v]) => v === chosen) || items[0];
  return `<div class="drop" data-group="${name}"><button type="button" class="drop-btn" aria-haspopup="true" aria-expanded="false"><small>${esc(title)}</small><b>${esc(now[1])}</b></button>
    <div class="drop-list" hidden>${items.map(([v, label]) => `<button type="button" data-v="${esc(v)}" class="${v === now[0] ? 'on' : ''}">${esc(label)}</button>`).join('')}</div></div>`;
}
function closeDrops(keep) {
  document.querySelectorAll('.drop').forEach(d => {
    if (d === keep) return;
    d.querySelector('.drop-list').hidden = true;
    d.querySelector('.drop-btn').setAttribute('aria-expanded', 'false');
  });
}
function onDrop(name, fn) {
  const drop = view.querySelector(`.drop[data-group="${name}"]`), button = drop.querySelector('.drop-btn'), list = drop.querySelector('.drop-list');
  drop.onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b === button) {
      closeDrops(drop);
      list.hidden = !list.hidden;
    } else {
      list.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      button.querySelector('b').textContent = b.textContent;
      list.hidden = true;
      fn(b.dataset.v);
    }
    button.setAttribute('aria-expanded', String(!list.hidden));
  };
}
// a tap anywhere else closes an open menu
document.addEventListener('click', ev => { if (!ev.target.closest('.drop')) closeDrops(); });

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
  const unpriced = state.cards.filter(e => unit(e) == null).length;
  view.innerHTML = `<h1>My collection</h1>
    <div class="banner"><div class="row"><span class="grow">Estimated value</span><button type="button" id="eye">${state.settings.hideValue ? 'Show' : 'Hide'}</button></div><div class="big" id="total"></div>
    <div>${count} card${count === 1 ? '' : 's'}${unpriced ? ` (${unpriced} without a price)` : ''}</div></div>
    ${points.length > 1 && !state.settings.hideValue ? `<div class="box"><div class="dim" id="point">Value over time</div><svg id="chart" viewBox="0 0 300 90" preserveAspectRatio="none"><polyline fill="none" stroke="#e8c56b" stroke-width="3" points="${line}"/></svg></div>` : ''}
    <a class="spendlink" href="#/purchases">${state.purchases?.length ? spendFigures() + '<span class="more">See purchases</span>' : '<span class="box center">Add what you bought to see total spent and profit / loss</span>'}</a>
    ${state.cards.length ? folderRows() : ''}
    ${state.cards.length ? `<h2>Most valuable</h2>${best.map(entryRow).join('')}<h2>Recently added</h2>${recent.map(entryRow).join('')}`
      : '<a class="box" href="#/scan">No cards yet. Tap here to scan your first one.</a>'}`;
  view.querySelectorAll('[data-open]').forEach(el => el.onclick = () => { filters.folder = el.dataset.open; filters.text = ''; rememberView(); });
  if (state.settings.hideValue) document.getElementById('total').textContent = '••••';
  else countTo(document.getElementById('total'), total(state.cards));
  // remembered with the collection, so it stays hidden after the app is closed
  document.getElementById('eye').onclick = () => { state.settings.hideValue = !state.settings.hideValue; save(); home(); };
  const chart = document.getElementById('chart');
  if (chart) chart.onpointerdown = chart.onpointermove = ev => {
    const r = chart.getBoundingClientRect();
    const i = Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * (points.length - 1));
    document.getElementById('point').textContent = `${state.history[i].date}: ${money(points[i])}`;
  };
}

function folderRows() {
  const rows = state.folders.map(f => [f, state.cards.filter(e => e.folder === f)]).filter(([, list]) => list.length);
  if (!rows.length) return '';
  return '<h2>Folders</h2>' + rows.map(([f, list]) => {
    const n = list.reduce((sum, e) => sum + e.qty, 0);
    return `<a class="box row" href="#/collection" data-open="${esc(f)}"><span class="grow"><b>${esc(f)}</b><br><span class="dim">${n} card${n === 1 ? '' : 's'}</span></span><b>${state.settings.hideValue ? '••••' : money(total(list))}</b></a>`;
  }).join('');
}

let lastQuery = '';
function search() {
  view.innerHTML = `<h1>Search</h1>
    <form id="f"><input id="q" type="search" enterkeyhint="search" placeholder="Name, or number like 136/189" value="${esc(lastQuery)}"><label></label><button class="main">Search</button></form>
    <p><a class="box" href="#/sets">Browse sets</a></p><div id="results"></div>`;
  const out = document.getElementById('results');
  const run = async () => {
    lastQuery = document.getElementById('q').value.trim();
    if (!lastQuery) return;
    out.textContent = 'Searching…';
    try {
      const found = await findCards(lastQuery);
      out.innerHTML = found.length
        ? `<div class="dim">${found.length} found${found.length > 60 ? ', showing 60' : ''}</div><div class="grid">${found.slice(0, 60).map(c => gridCard(c)).join('')}</div>`
        : 'No cards found.';
    } catch { out.textContent = 'Could not reach the card database. Check your connection and try again.'; }
  };
  document.getElementById('f').onsubmit = ev => { ev.preventDefault(); run(); };
  if (lastQuery) run();
}
// Every card the scanner knows: [id, name, number, picture]. Kept by the scanner, so this usually works offline.
let listed = null;
async function cardList() {
  if (listed) return listed;
  const url = 'https://raw.githubusercontent.com/TasosK23/CardScanPK/main/data/neural.json';
  try {
    const cache = await caches.open('cardindex-v1').catch(() => null);
    const res = (cache && await cache.match(url)) || await fetch(url);
    if (res.ok) listed = (await res.json()).cards.map(([id, name, localId, image]) => ({ id, name, localId, image: picture(image) }));
  } catch { /* the card database is asked as well */ }
  return listed || [];
}
// "029", "29" and "TG05" / "TG5" are the same number.
const numberKey = n => String(n).toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');

// Finds cards by name or by printed number. A number is never thrown away because the rest did not fit:
// the set total and any extra word only move the best matches to the front.
async function findCards(q) {
  const m = q.trim().match(/^(.*?)\s*(?<![A-Za-z\d])([A-Za-z]{0,5}\d{1,4}[A-Za-z]?)\s*(?:[\/\\|]\s*([A-Za-z]{0,4}\s?\d{1,4}))?$/);
  if (!m) return api('/cards?name=' + encodeURIComponent(q.trim()));
  const [, words, number, total] = m, want = numberKey(number);
  const digits = number.match(/\d+/)[0], letters = number.slice(0, number.indexOf(digits)).toUpperCase(), tail = number.slice(letters.length + digits.length);
  const forms = [...new Set([digits, String(+digits), digits.padStart(2, '0'), digits.padStart(3, '0')].map(d => letters + d + tail))];
  const [known, asked, sets] = await Promise.all([cardList(),
    Promise.all(forms.map(n => api('/cards?localId=eq:' + encodeURIComponent(n)).catch(() => null))),
    api('/sets').then(x => Array.isArray(x) ? x : []).catch(() => [])]);
  const found = new Map();
  for (const c of [...known, ...asked.flatMap(x => Array.isArray(x) ? x : [])])
    if (numberKey(c.localId) === want && !String(c.image || '').includes('/tcgp/')) found.set(c.id, c);
  if (!found.size && asked.every(x => !x) && !known.length) throw new Error('No connection');
  const order = new Map(sets.map((s, i) => [s.id, i]));
  const size = total ? +total.match(/\d+/)[0] : null;
  const word = words.toLowerCase().replace(/[^a-z0-9]/g, '');
  const plainer = t => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
  const cards = [...found.values()].map(c => {
    const setId = c.id.slice(0, c.id.lastIndexOf('-')), set = sets.find(s => s.id === setId);
    let rank = 0;
    if (size && set?.cardCount) rank += set.cardCount.official === size ? 4 : set.cardCount.total === size ? 3 : 0;
    if (word) rank += plainer(c.name).includes(word) ? 8 : plainer(setId) === word || plainer(set?.name || '').includes(word) ? 6 : 0;
    return { ...c, setName: set?.name || setId, rank, age: order.get(setId) ?? -1 };
  });
  const top = Math.max(0, ...cards.map(c => c.rank));
  const best = top ? cards.filter(c => c.rank === top) : cards;
  return best.sort((a, b) => b.age - a.age);
}

async function sets(alive) {
  view.innerHTML = backButton + '<h1>Sets</h1><input id="filter" placeholder="Filter sets"><div id="list">Loading…</div>';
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
  view.innerHTML = `${backButton}<h1>${esc(set.name)}</h1><div class="dim">${set.cards.filter(c => owned.has(c.id)).length} of ${set.cards.length} owned</div>
    <div class="grid">${set.cards.map(c => gridCard(c, !owned.has(c.id))).join('')}</div>`;
}

async function cardPage(alive, id) {
  view.innerHTML = 'Loading…';
  memo.delete('/cards/' + id); // always look finishes and prices up live
  const [card] = await Promise.all([api('/cards/' + encodeURIComponent(id)), loadExtras()]);
  await loadYears([card.set.id]);
  if (!alive()) return;
  const finishes = allFinishes(card);
  const pick = { finish: finishes[0].key, condition: state.settings.condition, grade: '' };
  view.innerHTML = `${backButton}${card.image ? `<img class="hero" draggable="false" alt="${esc(card.name)}" src="${esc(art(card.image, 'high'))}">` : ''}
    <h1>${esc(card.name)} ${(card.types || []).map(t => `<span class="badge" style="background:${TYPE_HUES[t] || '#d6d3d1'}">${esc(t)}</span>`).join('')}</h1><div class="dim">${esc(withYear(card.set.name, card.set.id))} · #${esc(card.localId)} · ${esc(card.rarity || '')}</div>
    <label>Finish</label><div id="finishes"></div>
    <label>Condition</label><div id="conditions"></div>
    <div class="worth"><div class="dim">Value per card</div><div class="big" id="value"></div><div class="dim" id="source"></div></div>
    <label for="qty">Quantity</label>${stepper(1)}
    <label>Save to</label><div id="folder"></div>
    <label></label><button class="main" id="add">Add to collection</button>
    <label></label><button id="wish">${state.wishlist.some(w => w.id === id) ? 'Remove from wishlist' : 'Add to wishlist'}</button>
    <p><a class="box center" href="#/scan">Scan another card</a></p>`;
  onStepper();
  tilt(view.querySelector('.hero'));
  zoom(view.querySelector('.hero'));
  const chosen = () => finishes.find(f => f.key === pick.finish);
  const show = () => {
    const value = document.getElementById('value');
    if (!value) return;
    if (pick.grade) {
      const id = productOf(card, chosen());
      countTo(value, psaPrice(id, pick.grade, cur()));
      value.style.color = '';
      document.getElementById('source').textContent = psaNote(id, pick.grade);
      loadPsa(id).then(changed => { if (changed && alive()) show(); });
      return;
    }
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
    view.querySelector('#conditions').innerHTML = gradePicker(pick);
  };
  view.querySelector('#finishes').onclick = ev => { const b = ev.target.closest('button'); if (b) { pick.finish = b.dataset.finish; drawChoices(); show(); } };
  view.querySelector('#conditions').onclick = ev => { const b = ev.target.closest('button'); if (!b) return; if (b.dataset.grade != null) { pick.grade = b.dataset.grade; psaFailed.clear(); } else pick.condition = b.dataset.cond; drawChoices(); show(); };
  drawChoices();
  show();
  document.getElementById('add').onclick = () => {
    const finish = chosen();
    const label = finish.label;
    const qty = Math.min(999, Math.max(1, Math.floor(+document.getElementById('qty').value) || 1));
    state.settings.folder = folder;
    addEntry(card, finish, pick.condition, qty, folder, '', pick.grade);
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

function addEntry(card, finish, condition, qty, folder, fallback = '', grade = '') {
  const same = state.cards.find(e => e.id === card.id && e.finish === finish.label && grading(e) === grading({ grade, condition }) && e.folder === folder);
  if (same) same.qty += qty;
  else state.cards.push({ uid: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), id: card.id, name: card.name,
    set: card.set.name, setId: card.set.id, number: card.localId, rarity: card.rarity || '', image: card.image || fallback,
    finishKey: finish.key, finish: finish.label, condition, grade, tcg: productOf(card, finish), language: 'English',
    qty, folder, added: Date.now(), checked: Date.now(), price: prices(card, finish) });
}

function entryPage(alive, uid) {
  const e = state.cards.find(x => x.uid === uid);
  if (!e) return location.hash = '#/collection';
  view.innerHTML = `${backButton}${shot(e) ? `<img class="hero" draggable="false" alt="${esc(e.name)}" src="${esc(art(shot(e), 'high'))}">` : ''}
    <h1>${esc(e.name)}</h1><div class="dim">${esc(withYear(e.set, e.setId))} · #${esc(e.number)} · ${esc(e.finish)}${e.rarity ? ' · ' + esc(e.rarity) : ''}</div>
    <div class="worth"><div class="dim">Value per card</div><div class="big" id="value">${money(unit(e))}</div><div class="dim" id="source"></div></div>
    <label>Condition</label><div id="cond"></div>
    <label for="qty">Quantity</label>${stepper(e.qty)}
    <label>Folder</label><div id="folder"></div>
    <p><a class="box" href="#/card/${esc(e.id)}">Add another finish</a></p>
    <button id="remove">Delete</button>`;
  zoom(view.querySelector('.hero'));
  if (!shot(e) && !extras) loadExtras().then(() => { if (alive() && shot(e)) entryPage(alive, uid); });
  const cond = view.querySelector('#cond');
  const showGrade = () => {
    if (!cond.isConnected) return;
    cond.innerHTML = gradePicker(e);
    document.getElementById('value').textContent = money(unit(e));
    document.getElementById('source').textContent = e.grade ? psaNote(e.tcg, e.grade) : '';
    if (e.grade) loadPsa(e.tcg).then(changed => { if (changed) showGrade(); });
  };
  cond.onclick = async ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    if (b.dataset.grade != null) {
      e.grade = b.dataset.grade; psaFailed.clear();
      if (e.grade && !e.tcg) {   // saved before graded prices existed
        try {
          const [card] = await Promise.all([api('/cards/' + encodeURIComponent(e.id)), loadExtras()]);
          e.tcg = productOf(card, allFinishes(card).find(f => f.key === e.finishKey || f.label === e.finish));
        } catch { toast('Could not load this card'); }
      }
    } else e.condition = b.dataset.cond;
    save(); showGrade();
  };
  showGrade();
  view.querySelector('#qty').onchange = ev => { e.qty = Math.min(999, Math.max(1, Math.floor(+ev.target.value) || 1)); ev.target.value = e.qty; save(); };
  folderPicker(view.querySelector('#folder'), e.folder, v => { e.folder = v; save(); });
  onStepper();
  view.querySelector('#remove').onclick = async () => {
    if (!await removeEntry(e)) return;
    if (state.cards.includes(e)) entryPage(alive, uid); else location.hash = '#/collection';
  };
}

const filters = { folder: 'All', sort: 'Date added', dir: 'desc', text: '' };
// Each comparator is ascending; the direction chips turn it round.
const released = e => state.released?.[e.setId] || '';
const byNumber = (a, b) => String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
const SORTS = { 'Date published': (a, b) => released(a).localeCompare(released(b)) || a.set.localeCompare(b.set) || byNumber(a, b),
  'Date added': (a, b) => a.added - b.added, Value: (a, b) => (unit(a) || 0) * a.qty - (unit(b) || 0) * b.qty,
  Name: (a, b) => a.name.localeCompare(b.name), Set: (a, b) => a.set.localeCompare(b.set) || String(a.number).localeCompare(String(b.number), undefined, { numeric: true }) };
const SORT_CHOICES = [['Value|desc', 'Value, high to low'], ['Value|asc', 'Value, low to high'],
  ['Date added|desc', 'Added, newest first'], ['Date added|asc', 'Added, oldest first'],
  ['Date published|desc', 'Published, newest first'], ['Date published|asc', 'Published, oldest first'],
  ['Name|asc', 'Name, A to Z'], ['Name|desc', 'Name, Z to A'], ['Set|asc', 'Set, A to Z'], ['Set|desc', 'Set, Z to A']];
const FIRST_DIR = { 'Date published': 'desc', 'Date added': 'desc', Value: 'desc', Name: 'asc', Set: 'asc' };
function rememberView() {
  state.settings.view = { folder: filters.folder, sort: filters.sort, dir: filters.dir };
  save();
}
function collection() {
  if (!['All', ''].includes(filters.folder) && !state.folders.includes(filters.folder)) filters.folder = 'All';
  view.innerHTML = `<h1>Collection</h1>
    <div class="searchrow"><input id="text" type="search" aria-label="Filter" value="${esc(filters.text)}" placeholder="Filter by name or set"></div>
    <div class="menus">${dropdown('folder', 'Folder', [['All', 'All cards'], ['', 'No folder'], ...state.folders.map(f => [f, f])], filters.folder)}
      ${dropdown('sort', 'Sort by', SORT_CHOICES, filters.sort + '|' + filters.dir)}</div>
    <div class="row toolrow">${chips('grid', [['2', '▦ 2'], ['3', '▦ 3'], ['4', '▦ 4']], String(state.settings.grid || 2))}<button type="button" id="pick">Select</button></div>
    <div id="list"></div>
    <div id="pickbar" hidden><span id="picked"></span><div class="pickacts"><button type="button" id="pickAll">All</button><button type="button" id="pickMove">Move</button><button type="button" id="pickDelete" class="danger">Delete</button><button type="button" id="pickCancel">Cancel</button></div></div>
    <h2>Folders</h2><div class="row"><input id="newFolder" placeholder="New folder name"><button id="addFolder" style="width:auto">Add folder</button></div>
    <label></label><button id="delFolder">Delete selected folder</button>
    <h2>Wishlist</h2>${state.wishlist.length ? `<div class="grid">${state.wishlist.map(c => gridCard(c)).join('')}</div>` : '<div class="dim">Empty</div>'}
    <h2>Export</h2><button id="csv">Export CSV</button>`;
  // While selecting: saved card -> how many of its copies are marked for deleting.
  let picking = null;
  const bar = () => {
    const n = picking ? [...picking.values()].reduce((sum, x) => sum + x, 0) : 0;
    view.querySelector('#pickbar').hidden = !picking;
    view.querySelector('#pick').hidden = !!picking;
    view.querySelector('#picked').textContent = n ? `${n} card${n === 1 ? '' : 's'} marked` : 'Tap cards to mark them';
    view.querySelector('#pickDelete').disabled = !n;
    view.querySelector('#pickMove').disabled = !n;
  };
  const mark = (el, e) => {
    const n = picking.get(e.uid) || 0;
    el.classList.toggle('marked', n > 0);
    el.querySelector('.delmark').textContent = n ? (e.qty > 1 ? `Delete ${n} of ${e.qty}` : 'Delete') : '';
  };
  const draw = () => {
    const t = filters.text.toLowerCase();
    const list = state.cards.filter(e => (filters.folder === 'All' || e.folder === filters.folder) && (e.name + ' ' + e.set).toLowerCase().includes(t)).sort((a, b) => (filters.dir === 'asc' ? 1 : -1) * SORTS[filters.sort](a, b));
    const copies = list.reduce((sum, e) => sum + e.qty, 0);
    document.getElementById('list').innerHTML = `<div class="summary"><span class="dim">${copies} card${copies === 1 ? '' : 's'}</span><b>${state.settings.hideValue ? '••••' : money(total(list))}</b></div>` +
      (list.length ? `<div class="tiles cols${state.settings.grid || 2}${picking ? ' picking' : ''}">${list.map(tile).join('')}</div>` : '<div class="dim">No cards here yet.</div>');
    if (picking) view.querySelectorAll('.tile').forEach(el => mark(el, state.cards.find(x => x.uid === el.dataset.uid)));
    bar();
  };
  view.querySelector('#list').onclick = async ev => {
    if (picking) {
      const el = ev.target.closest('.tile');
      if (!el) return;
      ev.preventDefault();
      const e = state.cards.find(x => x.uid === el.dataset.uid);
      // One tap marks one copy, each further tap one more; a tap past the last copy unmarks them all.
      picking.set(e.uid, ((picking.get(e.uid) || 0) + 1) % (e.qty + 1));
      buzz(15);
      mark(el, e);
      return bar();
    }
    const b = ev.target.closest('[data-del]');
    const e = b && state.cards.find(x => x.uid === b.dataset.del);
    if (e && await removeEntry(e)) draw();
  };
  draw();
  if (state.cards.some(e => !e.image)) loadExtras().then(() => { if (document.getElementById('list')) draw(); });
  onDrop('folder', v => { filters.folder = v; rememberView(); draw(); });
  view.querySelector('#text').oninput = ev => { filters.text = ev.target.value; draw(); };
  onDrop('sort', v => { [filters.sort, filters.dir] = v.split('|'); rememberView(); draw(); });
  onChips('grid', v => { state.settings.grid = +v; save(); draw(); });
  // everything on screen, or nothing if it is all marked already
  view.querySelector('#pickAll').onclick = () => {
    const shown = [...view.querySelectorAll('.tile')].map(el => state.cards.find(x => x.uid === el.dataset.uid));
    const every = shown.every(e => picking.get(e.uid) === e.qty);
    picking = new Map(every ? [] : shown.map(e => [e.uid, e.qty]));
    draw();
  };
  // moves whole saved cards, all their copies
  view.querySelector('#pickMove').onclick = async () => {
    const ids = [...picking].filter(([, n]) => n).map(([uid]) => uid);
    const answer = await popup('Move to folder', `${ids.length} card${ids.length === 1 ? '' : 's'}, with all copies.`,
      [['f:', 'No folder'], ...state.folders.map(f => ['f:' + f, f])]);
    if (!answer) return;
    const folder = answer.slice(2);
    state.cards.forEach(e => { if (ids.includes(e.uid)) e.folder = folder; });
    save(); collection(); toast(folder ? `Moved to ${folder}` : 'Moved out of folders');
  };
  view.querySelector('#pick').onclick = () => { if (!state.cards.length) return toast('No cards to delete'); picking = new Map(); draw(); };
  view.querySelector('#pickCancel').onclick = () => { picking = null; draw(); };
  view.querySelector('#pickDelete').onclick = async () => {
    const n = [...picking.values()].reduce((sum, x) => sum + x, 0);
    if (!await popup('Delete cards?', `${n} card${n === 1 ? '' : 's'} will be deleted from your collection.`, [['yes', `Delete ${n}`, 'danger']])) return;
    const offerUndo = undoable(render);
    for (const e of state.cards) e.qty -= picking.get(e.uid) || 0;
    state.cards = state.cards.filter(e => e.qty > 0);
    picking = null;
    save(); draw();
    offerUndo(`Deleted ${n}`);
  };
  view.querySelector('#addFolder').onclick = () => {
    const name = document.getElementById('newFolder').value.trim();
    if (!name || name === 'All' || state.folders.includes(name)) return toast('Choose a new name');
    state.folders.push(name); save(); collection();
  };
  view.querySelector('#delFolder').onclick = async () => {
    const name = filters.folder;
    if (name === 'All' || !name) return toast('Select a folder first');
    if (!await popup('Delete folder?', `"${name}" will be deleted. Its cards stay, with no folder.`, [['yes', 'Delete folder', 'danger']])) return;
    state.folders = state.folders.filter(f => f !== name);
    state.cards.forEach(e => { if (e.folder === name) e.folder = ''; });
    save(); collection();
  };
  view.querySelector('#csv').onclick = () => {
    const head = ['Name', 'Set', 'Year', 'Number', 'Rarity', 'Finish', 'Condition / grade', 'Language', 'Quantity', 'Folder', 'Value EUR', 'Value USD'];
    const rows = state.cards.map(e => [e.name, e.set, state.years?.[e.setId] || '', e.number, e.rarity, e.finish, grading(e), e.language, e.qty, e.folder,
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
// score: how close the card's numbers are (1 = identical); margin: how far ahead of the next name.
// Either a high score with a small lead, or a lower score (shine, glare) with a clear lead, counts at once.
// `again` is enough when two frames in a row say the same.
const SURE = { high: 0.72, lead: 0.04, low: 0.55, clear: 0.06, again: 0.58, apart: 0.035, maybe: 0.48 };
const fits = ({ found }) => !!found[0] && (found[0].score >= SURE.high ? margin(found) >= SURE.lead
  : found[0].score >= SURE.low && margin(found) >= SURE.clear);
let matcher = null, jobs = 0, scanned = [], scannerSeconds = 0;
const waiting = new Map();                       // job number -> who is waiting for the answer

// `first` is the matcher that loads new card pictures and reports them.
function startWorker(first = false) {
  return new Promise((ok, fail) => {
    const worker = new Worker('neural-worker.js');
    worker.first = first;
    worker.onmessage = ({ data }) => {
      if (data.updated) { if (worker.first) databaseNotice(data.added); }
      else if (data.ready) ok(worker);
      else if (data.failed) { worker.terminate(); fail(new Error(data.failed)); }
      else if (data.refreshed) worker.refreshed?.();
      else { waiting.get(data.job)?.(data); waiting.delete(data.job); }
    };
    worker.onerror = () => { worker.terminate(); fail(new Error('Scanner could not start')); };
  });
}

function getMatcher() {
  if (!matcher) matcher = startWorker(true).then(worker => [worker], err => { matcher = null; throw err; });
  return matcher;
}

// The whole camera frame (or photo) goes to the worker, which finds the card in it.
async function ask(worker, source, width, height) {
  const scale = Math.min(1, Math.sqrt(921600 / (width * height)));   // about 720 x 1280
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = g.getImageData(0, 0, canvas.width, canvas.height).data;
  const job = ++jobs;
  const answer = new Promise(done => waiting.set(job, done));
  worker.postMessage({ job, pixels, width: canvas.width, height: canvas.height }, [pixels.buffer]);
  const { found, box, outline, solid } = await answer;
  // the box as fractions of the source picture
  return { found, outline, solid, box: box && [box[0] / canvas.width, box[1] / canvas.height, box[2] / canvas.width, box[3] / canvas.height] };
}
const margin = found => found[0].score - (found.find(f => f.name !== found[0].name)?.score || 0);

// ---------- scanning ----------
let scanMode = 'single', current = null, lastSeen = '';
const picture = path => !path ? '' : path.startsWith('http') ? path : 'https://assets.tcgdex.net/en/' + path;
// TCGdex addresses need a size on the end; a ready-made .jpg does not.
const art = (url, size) => url.endsWith('.jpg') ? url : `${url}/${size}.webp`;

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
const worth = item => item.card && item.grade ? psaPrice(productOf(item.card, item.finish), item.grade, cur()) : item.card ? estimate(basePrice(item.card, item.finish, cur(), state.rate), item.condition, state.settings.percent) : null;

async function fill(item) {
  try {
    const [card] = await Promise.all([api('/cards/' + encodeURIComponent(item.id)), loadExtras()]);
    await loadYears([card.set.id]);
    item.card = card; item.finishes = allFinishes(card); item.finish = item.finishes[0]; item.failed = false;
  } catch { item.failed = true; }
}
const makeItem = best => ({ id: best.id, name: best.name, number: best.number, image: best.image || '',
  condition: state.settings.condition, grade: '', qty: 1, others: [] });

// Camera: the main back camera at high resolution, continuous focus, never zoomed.
async function openCamera() {
  const want = id => ({ video: { ...(id ? { deviceId: { exact: id } } : { facingMode: 'environment' }), width: { ideal: 1920 }, height: { ideal: 1080 } } });
  let stream;
  // the main camera found last time is opened straight away: looking for it means starting the camera twice
  const saved = state.settings.camera || state.settings.mainCamera;
  clearTimeout(closing);
  const same = !state.settings.camera || opened?.track.getSettings().deviceId === state.settings.camera;
  if (opened?.track.readyState === 'live' && same) return opened;
  releaseCamera();
  try { stream = await navigator.mediaDevices.getUserMedia(want(saved)); }
  catch (err) { if (!saved) throw err; stream = await navigator.mediaDevices.getUserMedia(want()); }
  const remember = () => { state.settings.mainCamera = stream.getVideoTracks()[0].getSettings().deviceId || ''; save(); };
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
    remember();
  }
  const track = stream.getVideoTracks()[0], caps = track.getCapabilities?.() || {};
  const set = what => track.applyConstraints({ advanced: [what] }).catch(() => {});
  if (caps.focusMode?.includes('continuous')) set({ focusMode: 'continuous' }); // no need to wait for these
  if (caps.zoom) set({ zoom: Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1)) });
  return opened = { stream, track, caps, set };
}

async function scan(alive) {
  state.settings.readNumber = false;   // the scanner always opens on the camera; Number is chosen each time
  view.innerHTML = `<div class="scanbar">
      <div class="seg"><button type="button" data-mode="single">Single</button><button type="button" data-mode="bulk">Bulk</button></div>
      <button type="button" id="torch" hidden>Light</button><button type="button" id="keys">Number</button>
      <label class="tool">Photo<input type="file" id="photo" accept="image/*"></label></div>
    <div class="stage"><div class="finder"><video id="video" playsinline muted></video><div class="outline"></div>
        <div class="numbox" id="numbox" hidden><span>Card number here</span></div>
        <button type="button" id="typeit" hidden>Type it instead</button></div>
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
    $('strip').innerHTML = !scanned.length ? '' : `<div class="thumbs">${scanned.slice(0, 5).map(x => x.image ? `<img alt="${esc(x.name)}" src="${esc(art(picture(x.image), 'low'))}">` : '<span></span>').join('')}</div>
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
      sheet.innerHTML = `<div class="head">${item.image ? `<img alt="${esc(item.name)}" src="${esc(art(picture(item.image), 'high'))}">` : ''}
          <div class="grow"><b>${esc(item.name)}</b><div class="dim">${item.card ? esc(withYear(item.card.set.name, item.card.set.id)) + ' · ' : ''}#${esc(item.number)}</div>
            <div class="big">${item.card ? money(value) : '…'}</div>
            ${item.others.length ? `<button type="button" class="link${item.twins ? ' warn' : ''}" data-act="wrong">${item.twins ? 'Same art in other sets. Check the number' : 'Wrong card?'}</button>` : ''}</div></div>
        <div class="body">${item.finishes ? `<div class="sub">Finish</div>${finishPicker(item.finishes, item.finish)}<div class="sub">Condition</div>${gradePicker(item)}${item.grade ? `<div class="dim">${esc(psaNote(productOf(item.card, item.finish), item.grade))}</div>` : ''}`
          : item.failed ? '<p>Could not load this card. Check your connection.</p><button type="button" data-act="retry">Try again</button>' : '<p class="center">Loading…</p>'}
          ${item.finishes ? '<div class="sub">Save to</div><div id="where"></div>' : ''}</div>
        <div class="foot"><button type="button" data-act="skip">Skip</button><button type="button" class="main" data-act="add" ${item.finishes ? '' : 'disabled'}>Add to collection</button></div>`;
      const where = sheet.querySelector('#where');
      if (where) folderPicker(where, folder, v => { folder = v; });
      sheet.onclick = onClick;
      if (item.grade && item.card) loadPsa(productOf(item.card, item.finish)).then(changed => { if (changed) draw(); });
    };
    const onClick = ev => {
      const b = ev.target.closest('button');
      if (!b || b.closest('#where')) return;
      if (b.dataset.finish) { item.finish = item.finishes.find(f => f.key === b.dataset.finish); buzz(15); }
      else if (b.dataset.cond) { item.condition = b.dataset.cond; buzz(15); }
      else if (b.dataset.grade != null) { item.grade = b.dataset.grade; psaFailed.clear(); buzz(15); }
      else if (b.dataset.act === 'retry') { item.failed = false; fill(item).then(draw); }
      else if (b.dataset.act === 'skip') return close();
      else if (b.dataset.act === 'wrong') return wrong(item, fromList);
      else if (b.dataset.act === 'add') {
        addEntry(item.card, item.finish, item.condition, item.qty, folder, picture(item.image), item.grade);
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
    open(`<div class="sub">Tap the right card</div><div class="body scroll"><div class="grid">${item.others.map(f => `<button type="button" class="pick" data-pick="${esc(f.id)}">${f.image ? `<img alt="" src="${esc(art(picture(f.image), 'low'))}">` : ''}${esc(f.name)} #${esc(f.number)}</button>`).join('')}</div></div>
      <div class="foot"><button type="button" data-act="back">Back</button></div>`);
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      const other = item.others.find(f => f.id === b.dataset.pick);
      if (other) Object.assign(item, { id: other.id, name: other.name, number: other.number, image: other.image || '', card: null, finishes: null, twins: false });
      if (fromList) { fill(item); return review(); }
      if (scanMode === 'bulk') confirmCard(item); else editor(item, false);
    };
  }

  // Bulk mode, after Done: every card in one list, each with its own finish and condition.
  let pileFolder = null;
  function review() {
    const at = sheet.querySelector('#pile')?.scrollTop || 0;
    pileFolder ??= startFolder();
    const sum = scanned.reduce((s, x) => s + (worth(x) || 0), 0);
    const loading = scanned.filter(x => !x.card && !x.failed);
    open(`<div class="head"><div class="grow"><b>${scanned.length} card${scanned.length === 1 ? '' : 's'}</b> · <b>${money(sum)}</b></div></div>
      <div class="body scroll" id="pile">${scanned.map((x, i) => `<div class="pilecard" data-row="${i}">
        <div class="pilehead">${x.image ? `<img alt="${esc(x.name)}" src="${esc(art(picture(x.image), 'low'))}">` : '<span class="ph"></span>'}
          <div class="grow"><b>${esc(x.name)}</b><div class="dim">${x.card ? esc(withYear(x.card.set.name, x.card.set.id)) + ' · ' : ''}#${esc(x.number)}</div>
            ${x.twins ? '<div class="warn">check set</div>' : ''}<b>${x.card ? money(worth(x)) : ''}</b></div>
          <div class="pilebtns"><button type="button" data-act="drop">Remove</button>${x.others.length ? '<button type="button" data-act="wrong">Wrong card?</button>' : ''}</div></div>
        ${x.finishes ? finishPicker(x.finishes, x.finish) + gradePicker(x) + (x.grade ? `<div class="dim">${esc(psaNote(productOf(x.card, x.finish), x.grade))}</div>` : '')
          : x.failed ? '<button type="button" data-act="retry">Could not load. Try again</button>' : '<div class="dim">Loading…</div>'}</div>`).join('')}</div>
      <div class="sub">Store in</div><div id="where"></div>
      <div class="foot"><button type="button" data-act="more">Scan more</button><button type="button" class="main" data-act="store" ${loading.length ? 'disabled' : ''}>Add ${scanned.length} to collection</button></div>`);
    sheet.querySelector('#pile').scrollTop = at;
    folderPicker(sheet.querySelector('#where'), pileFolder, v => { pileFolder = v; });
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b || b.closest('#where')) return;
      const item = scanned[+b.closest('[data-row]')?.dataset.row];
      if (b.dataset.finish) { item.finish = item.finishes.find(f => f.key === b.dataset.finish); buzz(15); review(); }
      else if (b.dataset.cond) { item.condition = b.dataset.cond; buzz(15); review(); }
      else if (b.dataset.grade != null) { item.grade = b.dataset.grade; psaFailed.clear(); buzz(15); review(); }
      else if (b.dataset.act === 'retry') { item.failed = false; fill(item).then(refreshPile); review(); }
      else if (b.dataset.act === 'drop') { scanned.splice(scanned.indexOf(item), 1); scanned.length ? review() : close(); }
      else if (b.dataset.act === 'wrong') wrong(item, true);
      else if (b.dataset.act === 'more') close();
      else if (b.dataset.act === 'store') {
        const good = scanned.filter(x => x.card);
        good.forEach(x => addEntry(x.card, x.finish, x.condition, x.qty, pileFolder, picture(x.image), x.grade));
        scanned = scanned.filter(x => !x.card);
        state.settings.folder = pileFolder;
        save(); buzz(40); toast(`${good.length} added${pileFolder ? ' to ' + pileFolder : ''}`);
        pileFolder = null;
        scanned.length ? review() : close();
      }
    };
    scanned.filter(x => x.grade && x.card).forEach(x => loadPsa(productOf(x.card, x.finish)).then(changed => { if (changed) refreshPile(); }));
    // show prices and finishes as late cards arrive
    if (loading.length) Promise.all(loading.map(fill)).then(refreshPile);
  }
  const refreshPile = () => { if (alive() && !sheet.hidden && sheet.querySelector('#pile')) review(); };

  function take(found) {
    const [best, ...rest] = found;
    const item = makeItem(best);
    item.others = rest.filter(f => f.score > best.score - 0.08);
    item.twins = item.others.some(f => f.name === best.name && best.score - f.score <= 0.03);
    lastSeen = best.id;
    buzz(60);
    if (scanMode === 'single') return editor(item, false);
    confirmCard(item);
  }

  // Bulk mode: only "is this the card?". Finish and condition are chosen for the whole pile at Done.
  function confirmCard(item) {
    current = item;
    open(`<div class="body scroll center">${item.image ? `<img class="hero" alt="${esc(item.name)}" src="${esc(art(picture(item.image), 'high'))}">` : ''}
        <div class="big">${esc(item.name)}</div><div class="dim" id="which">#${esc(item.number)}</div>
        ${item.twins ? '<div class="warn">Same art in other sets. Check the number.</div>' : ''}
        ${item.others.length ? '<button type="button" class="link" data-act="wrong">See other matches</button>' : ''}</div>
      <div class="foot"><button type="button" data-act="no">No</button><button type="button" class="main" data-act="yes">Yes, it's right</button></div>`);
    fill(item).then(() => { const which = sheet.querySelector('#which'); if (current === item && which && item.card) which.textContent = `${withYear(item.card.set.name, item.card.set.id)} · #${item.number}`; });
    sheet.onclick = ev => {
      const act = ev.target.closest('button')?.dataset.act;
      if (act === 'no') return close();
      if (act === 'wrong') return wrong(item, false);
      if (act !== 'yes') return;
      scanned.unshift(item);
      if (!item.card) fill(item);
      buzz(40);
      finder.classList.add('hit'); setTimeout(() => finder.classList.remove('hit'), 450);
      status(`${item.name} #${item.number} added. Next card.`);
      close();
    };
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
  function loop(pool) {
    const mine = ++scanRun;
    let recent = [], shown = '';
    // Closest matches, offered only while there really is a card in view.
    const guess = view.querySelector('#guess');
    const offer = list => {
      const key = list.map(f => f.id).join();
      if (key === shown) return;
      shown = key;
      guess.hidden = !list.length;
      guess.innerHTML = !list.length ? '' : `<div class="sub">Not sure. Tap your card</div><div class="options">${list.map(f => `<button type="button" data-id="${esc(f.id)}">
        ${f.image ? `<img alt="" src="${esc(art(picture(f.image), 'low'))}">` : ''}<span>${esc(f.name)} #${esc(f.number)}</span></button>`).join('')}</div>`;
      guess.onclick = ev => {
        const b = ev.target.closest('button');
        const pick = b && list.find(f => f.id === b.dataset.id);
        if (!pick) return;
        recent = []; offer([]);
        take([{ ...pick, score: 1 }]);
      };
    };
    offer([]);
    if (state.settings.readNumber) return readLoop(mine, offer);
    let seenAt = performance.now(), outlineAt = 0, unsureSince = performance.now();
    const since = (now, ms) => recent.filter(f => now - f.at < ms);

    // The art is not coming through: read the printed number instead.
    let reading = false, looks = 0;
    const byNumber = async box => {
      reading = true;
      try {
        const [x, y, w, h] = box, vw = video.videoWidth, vh = video.videoHeight;
        const text = await readNumber(video, [x * vw, (y + h * 0.84) * vh, w * vw, h * vh * 0.18], looks++);
        if (!text || !alive() || mine !== scanRun) return;
        const cards = await numbered(text);
        if (!cards.length || !alive() || mine !== scanRun) return;
        const seen = new Set(recent.flatMap(f => f.maybe.map(c => c.id)));
        const agreed = cards.filter(c => seen.has(c.id)), list = agreed.length ? agreed : cards;
        if (list.some(c => c.id === lastSeen)) return;
        if (list.length === 1) { recent = []; offer([]); take(list); }
        else { offer(list); offeredByNumber = performance.now(); }
      } catch { /* no reader or no connection: the picture match carries on */ }
      finally { reading = false; }
    };
    let offeredByNumber = 0;

    // one answer from one matcher
    const judge = seen => {
      const now = performance.now(), { found, box } = seen, top = found[0];
      if (seen.outline && top?.score >= SURE.maybe) { outlineAt = now; follow(box); }
      else if (now - outlineAt > 700) follow(null);
      const sure = fits(seen);
      recent = [...since(now, 2500), { at: now, sure: sure ? top.id : '', card: !!seen.solid,
        maybe: top?.score >= SURE.maybe ? found.slice(0, 3) : [] }];
      // the same card counts again only after it has been out of the picture for a moment
      if (seen.solid) seenAt = now;
      else if (now - seenAt > 1200) lastSeen = '';
      // a clear match counts at once; a weaker one has to be seen twice
      const agreed = !!top && top.score >= SURE.again && margin(found) >= SURE.apart
        && since(now, 1500).filter(f => f.maybe[0]?.id === top.id).length >= 2;
      if ((sure || agreed) && top.id !== lastSeen) {
        recent = []; unsureSince = now; offer([]); take(found);
        return;
      }
      // Glare, a torch or plastic can keep the match short of certain: let the person choose instead.
      if (sure) unsureSince = now;
      const seenOften = new Map();
      recent.forEach(f => f.maybe.forEach(card => {
        const x = seenOften.get(card.id) || { card, times: 0, total: 0 };
        x.times++; x.total += card.score;
        seenOften.set(card.id, x);
      }));
      const likely = [...seenOften.values()].filter(x => x.times >= 2 && x.card.id !== lastSeen)
        .sort((a, b) => b.total - a.total).slice(0, 3).map(x => x.card);
      const card = since(now, 1500).some(f => f.card);                  // gone when the card leaves
      if (!sure && box && (card || top?.score >= SURE.maybe) && !reading && now - unsureSince > 700) byNumber(box);
      if (now - offeredByNumber < 4000) return;                          // leave the number's choices up
      if (card && likely.length && now - unsureSince > 900) offer(likely);
      else if (sure || !card) offer([]);
    };

    const work = async matcher => {
      while (alive() && mine === scanRun) {
        if (video.videoWidth) {
          const seen = await ask(matcher, video, video.videoWidth, video.videoHeight);
          if (mine !== scanRun || !alive()) return;
          judge(seen);
        }
        await new Promise(ok => setTimeout(ok, 15));
      }
    };
    work(pool[0]);
  }

  // Number mode: read the box again and again, each time cleaned up another way.
  async function readLoop(mine, offer) {
    const live = () => alive() && mine === scanRun;
    let looks = 0, empty = 0;
    follow(null);
    while (live()) {
      try {
        const text = video.videoWidth ? await readNumber(video, under($('numbox')), looks++) : '';
        if (!live()) return;
        if (!text) { if (++empty > 6) lastSeen = ''; }       // the card has left: it may be scanned again
        else {
          empty = 0;
          status(`Read ${text}…`);
          const list = await numbered(text);
          if (!live()) return;
          if (!list.length) status(`Read ${text}, but no set has that number. Hold steady.`);
          else if (list.some(c => c.id === lastSeen)) status('Same card. Show the next one.');
          else if (list.length === 1) { offer([]); take(list); return; }
          else { offer(list); status('More than one card has that number. Tap yours.'); }
        }
      } catch { status('The number reader could not load. Check your connection.'); await new Promise(ok => setTimeout(ok, 2000)); }
      await new Promise(ok => setTimeout(ok, 60));
    }
  }

  view.querySelector('.seg').onclick = ev => {
    const mode = ev.target.dataset.mode;
    if (!mode || mode === scanMode) return;
    scanMode = mode;
    status(mode === 'bulk' ? 'Show cards one by one, then press Done' : 'Show a card to the camera.');
    if (state.settings.readNumber) status('Fill the box with the bottom of the card');
    current = null; sheet.hidden = true; drawStrip(); resume();
  };
  $('typeit').onclick = () => {
    open(`<form class="row" id="typed"><input id="num" placeholder="Card number, e.g. 029/086" autocomplete="off" enterkeyhint="search"><button>Find</button></form>
      <div class="body scroll" id="hits"></div><div class="foot"><button type="button" data-act="back">Back</button></div>`);
    let cards = [];
    sheet.querySelector('#typed').onsubmit = async ev => {
      ev.preventDefault();
      const text = sheet.querySelector('#num').value.trim(), hits = sheet.querySelector('#hits');
      if (!text) return;
      try {
        cards = (await findCards(text)).slice(0, 60);
        hits.innerHTML = cards.length ? `<div class="grid">${cards.map(c => `<button type="button" class="pick" data-pick="${esc(c.id)}">${c.image ? `<img alt="" src="${esc(art(c.image, 'low'))}">` : ''}${esc(c.name)} #${esc(c.localId)}${c.setName ? `<span class="dim">${esc(c.setName)}</span>` : ''}</button>`).join('')}</div>` : '<p>No card found. Try the number alone, or the name.</p>';
      } catch { hits.innerHTML = '<p>The card database could not be reached.</p>'; }
    };
    sheet.onclick = ev => {
      const b = ev.target.closest('button');
      if (!b) return;
      const c = cards.find(x => x.id === b.dataset.pick);
      if (c) {
        sheet.hidden = true;
        take([{ id: c.id, name: c.name, number: c.localId, image: c.image ? c.image.split('/en/').pop() : '', score: 1 }]);
        if (scanMode === 'bulk') resume();
      } else if (b.dataset.act === 'back') close();
    };
  };
  // Number: read the printed number instead of matching the picture.
  const showMode = () => {
    const on = !!state.settings.readNumber;
    $('keys').classList.toggle('on', on);
    $('numbox').hidden = $('typeit').hidden = !on;
    view.querySelector('.outline').hidden = on;
    status(on ? 'Fill the box with the bottom of the card' : 'Show a card to the camera.');
  };
  $('keys').onclick = () => {
    state.settings.readNumber = !state.settings.readNumber;
    save(); close(); showMode();
  };
  // the part of the camera picture that lies under an element on the screen
  const under = element => {
    const seen = finder.getBoundingClientRect(), r = element.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
    const scale = Math.max(seen.width / vw, seen.height / vh), left = (seen.width - vw * scale) / 2, top = (seen.height - vh * scale) / 2;
    return [(r.left - seen.left - left) / scale, (r.top - seen.top - top) / scale, r.width / scale, r.height / scale];
  };
  // The cards that carry this number in a set of that size, as entries take() and offer() understand.
  const numbered = async text => (await findCards(text)).filter(c => c.rank > 0).slice(0, 3)
    .map(c => ({ id: c.id, name: c.name, number: c.localId, image: c.image ? c.image.split('/en/').pop() : '', score: 1 }));
  $('photo').onchange = async ev => {
    const file = ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    scanRun++; current = null; sheet.hidden = true;
    status('Reading the photo…');
    try {
      const [[worker], image] = await Promise.all([getMatcher(), createImageBitmap(file)]);
      let found = [];
      found = (await ask(worker, image, image.width, image.height)).found;
      if (!alive()) return;
      if (found[0] && found[0].score >= SURE.maybe) take(found);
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
  status(camera ? 'Setting up the scanner (the first time takes longer)…' : $('status').textContent);
  try {
    ready = await getMatcher();
    if (!alive() || !camera) return;
    showMode();
    resume();
    numberReader().catch(() => {}); // ready for the first card that needs it
  } catch { status('The scanner could not load. Check your connection, or use Number.'); }
}

function validBackup(d) {
  return d && Array.isArray(d.cards) && Array.isArray(d.folders) && Array.isArray(d.wishlist) && Array.isArray(d.history) && d.settings &&
    d.cards.every(e => e && typeof e.name === 'string' && typeof e.set === 'string' && e.price && Number.isFinite(e.qty));
}
function settings() {
  const s = state.settings;
  view.innerHTML = `<h1>Settings</h1>
    <div class="panel"><h2>Prices</h2><label>Price source</label>${chips('currency', [['eur', 'Cardmarket (€)'], ['usd', 'TCGplayer ($)']], s.currency)}
    <button id="update">Update prices now</button></div>
    <div class="panel"><h2>Cards</h2><label>Default condition</label><div id="cond"></div></div>
    <div class="panel"><h2>PSA graded cards</h2>
    <label for="psakey">PSA price key</label><input id="psakey" type="password" autocomplete="off" value="${esc(s.psaKey || '')}" placeholder="Paste your free key">
    <div class="dim">Only needed for graded cards. Free at <a href="https://www.pokemonpricetracker.com/">pokemonpricetracker.com</a>. It stays on this phone.</div>
    </div>
    <div class="panel"><h2>Scanner camera</h2><div id="cam"></div></div>
    <div class="panel"><h2>Condition % of market price</h2><div class="pcts">
    ${CONDITIONS.map((c, i) => `<div><label for="p${i}">${c}</label><input id="p${i}" data-c="${c}" type="number" min="0" max="300" value="${s.percent[c]}"></div>`).join('')}</div>
    <button id="reset">Reset percentages</button></div>
    <div class="panel"><h2>App</h2><div class="dim">Version ${APP_VERSION}${scannerSeconds ? ` · scanner was ready in ${scannerSeconds.toFixed(1)} s` : ''}</div><button id="check">Check for updates</button></div>
    <div class="panel"><h2>Backup</h2><button id="backup">Save backup file</button>
    <label for="file">Restore backup</label><input type="file" id="file" accept=".json"></div>
    <div class="panel"><h2>Credits</h2><div class="dim">Card recognition: models from <a href="https://github.com/HanClinto/CollectorVision">CollectorVision</a> (AGPL-3.0). <a href="https://github.com/TasosK23/CardScanPK">This app's source code</a>.</div></div>`;
  view.querySelector('#psakey').onchange = ev => { s.psaKey = ev.target.value.trim(); psaFailed.clear(); save(); toast(s.psaKey ? 'Key saved' : 'Key removed'); };
  onChips('currency', v => { s.currency = v; save(); });
  const cond = view.querySelector('#cond');
  cond.innerHTML = conditionPicker(s.condition);
  cond.onclick = ev => { const b = ev.target.closest('button'); if (b) { s.condition = b.dataset.cond; save(); cond.innerHTML = conditionPicker(s.condition); } };
  const cam = view.querySelector('#cam');
  let cameras = [];
  const drawCameras = () => {
    cam.innerHTML = dropdown('cam', 'Camera', [['', 'Automatic'], ...cameras.map(d => [d.deviceId, d.label])], s.camera || '');
    onDrop('cam', v => { s.camera = v; save(); });
  };
  drawCameras();
  navigator.mediaDevices?.enumerateDevices().then(list => { cameras = list.filter(d => d.kind === 'videoinput' && d.label); drawCameras(); });
  view.querySelectorAll('[data-c]').forEach(input => input.onchange = () => {
    const n = Number(input.value);
    s.percent[input.dataset.c] = input.value !== '' && n >= 0 && n <= 300 ? n : DEFAULT_PERCENT[input.dataset.c];
    input.value = s.percent[input.dataset.c];
    save();
  });
  view.querySelector('#reset').onclick = () => { s.percent = { ...DEFAULT_PERCENT }; save(); settings(); };
  view.querySelector('#check').onclick = () => checkUpdate(true);
  view.querySelector('#update').onclick = async () => { toast('Updating…'); const failed = await refresh(true); toast(failed ? `${failed} could not update` : 'Prices updated'); };
  view.querySelector('#backup').onclick = () => download('cardscannerpk-backup.json', JSON.stringify(state, (k, v) => k === 'psaKey' ? undefined : v), 'application/json');
  view.querySelector('#file').onchange = async ev => {
    try {
      const data = JSON.parse(await ev.target.files[0].text());
      if (!validBackup(data)) throw new Error();
      if (!await popup('Restore backup?', 'Your current collection will be replaced with the one in this file.', [['yes', 'Replace', 'danger']])) return;
      const psaKey = s.psaKey;
      data.cards.forEach(e => { e.uid = String(e.uid); e.grade = /^([1-9]|10)$/.test(e.grade) ? String(e.grade) : ''; e.tcg = String(e.tcg || '').replace(/\D/g, ''); e.qty = Math.max(1, Math.floor(e.qty)); });
      state = { ...blank(), ...data, settings: { ...blank().settings, ...data.settings, percent: { ...DEFAULT_PERCENT, ...data.settings.percent } } };
      if (psaKey) state.settings.psaKey = psaKey;
      delete state.psa;
      state.purchases = (Array.isArray(state.purchases) ? state.purchases : []).filter(p => p && typeof p.name === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.date) && p.price >= 0)
        .map(p => ({ id: String(p.id).replace(/\W/g, ''), name: p.name, price: +p.price, qty: Math.max(1, Math.floor(p.qty) || 1), date: p.date, cur: p.cur === 'usd' ? 'usd' : 'eur', added: +p.added || 0 }));
      save(); toast('Restored'); settings();
    } catch { toast('That is not a valid backup'); }
  };
}

// ---------- router ----------
const routes = { home, purchases, search, sets, set: setPage, card: cardPage, entry: entryPage, scan, collection, settings };
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const TABS = [['home', 'Home', '#38bdf8', 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5'],
  ['search', 'Search', '#c084fc', 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5'],
  ['scan', 'Scan', '#ffcb3d', 'M4 8V5h4M16 5h4v3M20 16v3h-4M8 19H4v-3M7 12h10'],
  ['collection', 'Collection', '#4ade80', 'M3 6h7l2 2h9v11H3z'],
  ['settings', 'Settings', '#fb7185', 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6']];
let visit = 0;
async function render() {
  const [, name = 'home', ...rest] = location.hash.split('/');
  stopCamera(true);
  const mine = ++visit, alive = () => mine === visit;
  const tab = { purchases: 'home', sets: 'search', set: 'search', card: 'search', entry: 'collection' }[name] || name;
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
  const began = performance.now();
  getMatcher().then(() => { scannerSeconds = (performance.now() - began) / 1000; }, () => {});  // first thing, so it is ready sooner
  try {
    db = await openDb();
    const saved = await load();
    if (saved) state = saved;
  } catch { toast('Storage is unavailable, changes will not be kept'); }
  // New cards arrive by themselves: check now and whenever the app comes back to the front.
  const checkCards = () => getMatcher().then(pool => {
    pool[0].refreshed = () => pool.slice(1).forEach(w => w.postMessage({ refresh: true }));
    pool[0].postMessage({ refresh: true });
  }).catch(() => {});
  setTimeout(checkCards, 300);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkCards(); });
  Object.assign(filters, state.settings.view || {});
  if (!SORTS[filters.sort]) filters.sort = 'Date added';
  const places = {};
  window.onhashchange = async ev => {
    const from = new URL(ev.oldURL).hash, to = location.hash;
    places[from] = window.scrollY;
    document.querySelector('.zoomed')?.remove();
    await render();
    // coming back from a card: same place in the list
    if (/^#\/(card|entry)\//.test(from) && !/^#\/(card|entry)\//.test(to)) window.scrollTo(0, places[to] || 0);
  };
  view.addEventListener('click', ev => {
    if (ev.target.closest('[data-back]')) history.length > 1 ? history.back() : location.hash = '#/collection';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();   // never left running in the background
    else if (location.hash === '#/scan') render();
  });
  await render();
  loadYears(state.cards.map(e => e.setId)).then(changed => { if (changed && location.hash !== '#/scan') render(); });
  if (state.cards.length) { await refresh(false); if (['', '#/home'].includes(location.hash)) home(); }
  navigator.storage?.persist?.();
  navigator.serviceWorker?.register('sw.js').catch(() => {});
})();
