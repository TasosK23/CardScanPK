// What was bought (packs, boxes...), what it cost, and how that compares with the cards' value.
const KINDS = ['Booster pack', 'Booster box', 'Elite Trainer Box', 'Tin', 'Single card'];

// A purchase keeps the currency it was typed in; null if it cannot be converted yet.
function inCurrency(amount, from) {
  if (from === cur()) return amount;
  if (!state.rate) return null;
  return from === 'usd' ? amount * state.rate : amount / state.rate;
}
const cost = p => inCurrency(p.price * p.qty, p.cur) || 0;
const spent = () => (state.purchases || []).reduce((sum, p) => sum + cost(p), 0);
// Profit and loss looks at every card, except those in folders switched off (old cards, say).
const counted = () => state.cards.filter(e => !(state.settings.plSkip || []).includes(e.folder || ''));
const signed = n => (n > 0.004 ? '+' : n < -0.004 ? '−' : '') + money(Math.abs(n));
const tone = n => n > 0.004 ? 'up' : n < -0.004 ? 'down' : '';

// The two figures, on Home and on the Purchases page.
function spendFigures(hidden = state.settings.hideValue) {
  const shown = text => hidden ? '••••' : text;
  const out = spent(), pl = total(counted()) - out;
  return `<div class="figures"><div><span class="dim">Total spent</span><b>${shown(money(out))}</b></div>
    <div><span class="dim">Profit / loss</span><b class="${hidden ? '' : tone(pl)}">${shown(signed(pl))}</b></div></div>`;
}

let editingPurchase = null;
function purchases() {
  const list = [...(state.purchases || [])].sort((a, b) => b.date.localeCompare(a.date) || b.added - a.added);
  const old = list.find(p => p.id === editingPurchase);
  const symbol = (old?.cur || cur()) === 'eur' ? '€' : '$';
  const skip = state.settings.plSkip || [];
  const folders = [['', 'No folder'], ...state.folders.map(f => [f, f])];
  const skipping = skip.length && state.history.some(h => !h.f && h.date < today());
  const hidden = state.settings.hidePL;
  const shown = text => hidden ? '••••' : text;
  view.innerHTML = `<div class="titlerow"><h1>Profit / loss</h1><button type="button" class="pleye" id="pleye">${hidden ? 'Show' : 'Hide'}</button></div>
    ${spendFigures(!!hidden)}
    ${hidden ? '' : '<div class="box chartbox" id="plchart"></div>'}
    ${skipping ? '<div class="dim">With folders switched off, the value line starts from today: earlier days were not saved per folder.</div>' : ''}
    <form class="panel" id="buy"><h2>${old ? 'Edit purchase' : 'Add a purchase'}</h2>
      <label for="what">What you bought</label><input id="what" maxlength="60" required placeholder="Delta Reign booster pack" value="${esc(old?.name || '')}">
      <div class="chips kinds">${KINDS.map(k => `<button type="button" data-kind="${k}">${k}</button>`).join('')}</div>
      <div class="duo"><div><label for="price">Price each (${symbol})</label><input id="price" type="number" inputmode="decimal" min="0" step="0.01" required value="${old ? old.price : ''}"></div>
        <div><label for="count">Quantity</label><input id="count" type="number" inputmode="numeric" min="1" max="999" step="1" required value="${old?.qty || 1}"></div></div>
      <label for="when">Date bought</label><input id="when" type="date" required value="${esc(old?.date || today())}">
      <button class="main">${old ? 'Save changes' : 'Add purchase'}</button>
      ${old ? '<button type="button" id="cancelEdit">Cancel</button>' : ''}</form>
    <h2>History</h2>${list.length ? list.map(p => `<div class="box row buyrow"><div class="grow"><b>${esc(p.name)}</b>
        <div class="dim">${new Date(p.date + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${p.qty} × ${shown(money(inCurrency(p.price, p.cur)))}</div></div>
      <b>${shown(money(cost(p)))}</b>
      <div class="buyacts"><button type="button" data-edit="${esc(p.id)}">Edit</button><button type="button" data-remove="${esc(p.id)}">Delete</button></div></div>`).join('')
      : '<div class="dim">Nothing yet. Add your first pack or box above.</div>'}
    <h2>Cards counted in profit / loss</h2>
    <div class="dim">Profit / loss is the value of these cards minus what you spent. Switch off folders you did not buy, such as old cards.</div>
    <div class="chips count-in">${folders.map(([v, label]) => `<button type="button" data-in="${esc(v)}" class="${skip.includes(v) ? '' : 'on'}">${esc(label)}</button>`).join('')}</div>`;

  view.querySelector('#pleye').onclick = () => { state.settings.hidePL = !state.settings.hidePL; save(); purchases(); };
  const graph = view.querySelector('#plchart');
  if (graph) plChart(graph);
  const what = view.querySelector('#what');
  view.querySelector('.kinds').onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    // keep a set name already typed, swap only the kind
    const set = KINDS.reduce((t, k) => t.replace(new RegExp('\\s*' + k + '$', 'i'), ''), what.value.trim());
    what.value = set ? `${set} ${b.dataset.kind.toLowerCase()}` : b.dataset.kind;
  };
  view.querySelector('#buy').onsubmit = ev => {
    ev.preventDefault();
    const name = what.value.trim(), price = Number(view.querySelector('#price').value);
    const qty = Math.min(999, Math.max(1, Math.floor(+view.querySelector('#count').value) || 1));
    const date = view.querySelector('#when').value;
    if (!name || !(price >= 0) || !date) return toast('Fill in what, price and date');
    if (old) Object.assign(old, { name, price, qty, date });
    else (state.purchases ||= []).push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, price, qty, date, cur: cur(), added: Date.now() });
    editingPurchase = null;
    save(); buzz(30); purchases(); toast(old ? 'Saved' : 'Purchase added');
  };
  view.querySelector('#cancelEdit')?.addEventListener('click', () => { editingPurchase = null; purchases(); });
  view.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editingPurchase = b.dataset.edit; purchases(); window.scrollTo(0, 0); });
  view.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => {
    const before = [...state.purchases];
    state.purchases = state.purchases.filter(p => p.id !== b.dataset.remove);
    editingPurchase = null;
    save(); purchases();
    toast('Purchase deleted', 'Undo', () => { state.purchases = before; save(); render(); });
  });
  view.querySelector('.count-in').onclick = ev => {
    const b = ev.target.closest('button');
    if (!b) return;
    const now = state.settings.plSkip || [], v = b.dataset.in;
    state.settings.plSkip = now.includes(v) ? now.filter(x => x !== v) : [...now, v];
    save();
    const at = window.scrollY; purchases(); window.scrollTo(0, at);
  };
}

// ---------- charts: prices on the left, dates below, a marker that can be dragged ----------
const dayNumber = d => Date.parse(d + 'T12:00') / 86400000;
const shortDay = d => new Date(d + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// Round steps (1, 2, 5, 10...) that cover the values.
function ticks(low, high) {
  if (high - low < 1e-6) { low -= 1; high += 1; }
  const rough = (high - low) / 3, unit10 = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map(m => m * unit10).find(s => s >= rough);
  const out = [];
  for (let v = Math.floor(low / step) * step; v < high + step - 1e-9; v += step) out.push(v);
  return out;
}

// series: [{ name, color, step, values: one per date, null where unknown }]
function lineChart(box, dates, series) {
  const symbol = cur() === 'eur' ? '€' : '$';
  const known = series.flatMap(s => s.values).filter(v => v != null);
  const marks = ticks(Math.min(...known), Math.max(...known));
  const low = marks[0], high = marks[marks.length - 1];
  const label = v => symbol + (Number.isInteger(marks[1] - marks[0]) ? Math.round(v) : v.toFixed(2));
  const width = Math.max(240, box.clientWidth), height = 184, left = 16 + Math.max(...marks.map(v => label(v).length)) * 6.5, right = width - 12, top = 10, bottom = height - 36;
  const first = dayNumber(dates[0]), span = dayNumber(dates[dates.length - 1]) - first;
  const x = i => span ? left + (dayNumber(dates[i]) - first) / span * (right - left) : (left + right) / 2;
  const y = v => bottom - (v - low) / (high - low) * (bottom - top);
  const path = s => {
    let d = '', on = false, before = 0;
    s.values.forEach((v, i) => {
      if (v == null) return;
      d += !on ? `M${x(i)} ${y(v)}` : s.step ? `H${x(i)}V${y(v)}` : `L${x(i)} ${y(v)}`;
      on = true; before = v;
    });
    return d;
  };
  box.innerHTML = `<div class="readout"></div>
    <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}">
      ${marks.map(v => `<line class="gridline" x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${label(v)}</text>`).join('')}
      <text x="${left}" y="${height - 3}">${shortDay(dates[0])}</text>${span ? `<text x="${right}" y="${height - 3}" text-anchor="end">${shortDay(dates[dates.length - 1])}</text>` : ''}
      ${series.map(s => `<path d="${path(s)}" stroke="${s.color}"/>` + s.values.map((v, i) => v == null || s.values.filter(n => n != null).length > 1 ? '' : `<circle cx="${x(i)}" cy="${y(v)}" r="4" fill="${s.color}"/>`).join('')).join('')}
      <g class="marker"><line y1="${top}" y2="${bottom}"/>${series.map(s => `<circle class="dot" r="5" stroke="${s.color}"/>`).join('')}<circle class="knob" cy="${bottom + 9}" r="9"/><path class="grip" d=""/></g>
    </svg>`;
  const svg = box.querySelector('svg'), marker = svg.querySelector('.marker'), dots = marker.querySelectorAll('.dot');
  let at = -1;
  const move = i => {
    if (i !== at && at >= 0) buzz(8);
    at = i;
    const line = marker.querySelector('line'), knob = marker.querySelector('.knob');
    line.setAttribute('x1', x(i)); line.setAttribute('x2', x(i)); knob.setAttribute('cx', x(i));
    marker.querySelector('.grip').setAttribute('d', `M${x(i) - 3} ${bottom + 5}v8M${x(i) + 3} ${bottom + 5}v8`);
    series.forEach((s, n) => {
      const v = s.values[i];
      dots[n].style.display = v == null ? 'none' : '';
      if (v != null) { dots[n].setAttribute('cx', x(i)); dots[n].setAttribute('cy', y(v)); }
    });
    box.querySelector('.readout').innerHTML = `<span class="dim">${new Date(dates[i] + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>` +
      series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)} <b>${s.values[i] == null ? 'not recorded' : money(s.values[i])}</b></span>`).join('');
  };
  const follow = ev => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * width / r.width;
    let best = 0;
    dates.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    move(best);
  };
  svg.onpointerdown = ev => { try { svg.setPointerCapture(ev.pointerId); } catch {} follow(ev); };
  svg.onpointermove = ev => { if (ev.buttons || ev.pointerType === 'touch') follow(ev); };
  move(dates.length - 1);
}

// Value of the counted cards on a recorded day, or null if that day has no record of them.
function valueOn(point) {
  const skip = state.settings.plSkip || [];
  if (!skip.length) return point[cur()];
  if (!point.f) return null;
  return Object.entries(point.f).reduce((sum, [folder, v]) => sum + (skip.includes(folder) ? 0 : v[cur() === 'eur' ? 0 : 1]), 0);
}

// Value of the counted cards against money spent, day by day.
function plChart(box) {
  const buys = state.purchases || [];
  const dates = [...new Set([...state.history.map(p => p.date), ...buys.map(p => p.date), today()])].filter(d => d <= today()).sort();
  const recorded = new Map(state.history.map(p => [p.date, valueOn(p)]));
  let last = null;
  const value = dates.map(d => {
    if (d === today()) return total(counted());
    const v = recorded.has(d) ? recorded.get(d) : last;
    return (last = v ?? last);
  });
  const paid = dates.map(d => buys.filter(p => p.date <= d).reduce((sum, p) => sum + cost(p), 0));
  lineChart(box, dates, [{ name: 'Value', color: '#e8c56b', values: value }, { name: 'Spent', color: '#7aa2ff', step: true, values: paid }]);
}
