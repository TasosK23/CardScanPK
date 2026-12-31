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
const shown = text => state.settings.hideValue ? '••••' : text;

// The two figures, on Home and on the Purchases page.
function spendFigures() {
  const out = spent(), pl = total(counted()) - out;
  return `<div class="figures"><div><span class="dim">Total spent</span><b>${shown(money(out))}</b></div>
    <div><span class="dim">Profit / loss</span><b class="${state.settings.hideValue ? '' : tone(pl)}">${shown(signed(pl))}</b></div></div>`;
}

let editingPurchase = null;
function purchases() {
  const list = [...(state.purchases || [])].sort((a, b) => b.date.localeCompare(a.date) || b.added - a.added);
  const old = list.find(p => p.id === editingPurchase);
  const symbol = (old?.cur || cur()) === 'eur' ? '€' : '$';
  const skip = state.settings.plSkip || [];
  const folders = [['', 'No folder'], ...state.folders.map(f => [f, f])];
  view.innerHTML = `${backButton}<h1>Purchases</h1>
    ${state.purchases?.length ? spendFigures() : ''}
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
