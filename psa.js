// PSA graded prices: PokemonPriceTracker's sold prices (eBay and Fanatics Collect), looked up by
// TCGplayer product. The key is the owner's own free one, kept only on this device (Settings).
const PSA_API = 'https://www.pokemonpricetracker.com/api/v2/cards?includeEbay=true&tcgPlayerId=';
const PSA_FRESH = 24 * 3600e3;   // the free plan allows about 50 card lookups a day
const psaBusy = new Map(), psaFailed = new Map();

// The TCGplayer listing behind a card's finish, or '' when there is none.
function productOf(card, finish) {
  if (!card || !finish) return '';
  if (finish.extra) return (String(finish.key).match(/\d+/) || [''])[0];
  const own = finish.tcg || card.pricing?.tcgplayer?.[TCGPLAYER_KEYS[finish.type]]?.productId;
  if (own) return String(own);
  if (finish.special) return '';
  const start = cardKey(card.name, card.localId, ''), end = '|' + plain(card.set.name);
  const key = Object.keys(extras?.base || {}).find(k => k.startsWith(start) && k.endsWith(end));
  return key ? String(extras.base[key][0].id) : '';
}

// The API's answer -> { '10': { usd, sales, last }, ... }
function psaGrades(answer) {
  const card = [].concat(answer?.data || [])[0];
  const ebay = card?.ebay?.salesByGrade || card?.ebay || {};
  const out = {};
  for (let g = 1; g <= 10; g++) {
    const x = ebay['psa' + g];
    const usd = Number(x?.smartMarketPrice?.price || x?.medianPrice || x?.averagePrice || x?.avg);
    if (usd > 0) out[g] = { usd, sales: Number(x.count) || 0, last: String(x.lastSaleDate || '').slice(0, 10) };
  }
  return out;
}

const psaStale = id => !(state.psa?.[id] && Date.now() - state.psa[id].at < PSA_FRESH);

// Fetches one listing's graded prices unless they are fresh. Resolves true when the cache changed.
function loadPsa(id) {
  if (!id || !state.settings.psaKey || !psaStale(id) || psaFailed.has(id)) return Promise.resolve(false);
  if (!psaBusy.has(id)) psaBusy.set(id, (async () => {
    try {
      const res = await fetch(PSA_API + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + state.settings.psaKey } });
      if (res.status === 401 || res.status === 403) throw new Error('The price key was refused. Check it in Settings.');
      if (res.status === 429) throw new Error('Today’s free PSA lookups are used up.');
      if (!res.ok) throw new Error('The PSA price server answered ' + res.status + '.');
      (state.psa ||= {})[id] = { at: Date.now(), grades: psaGrades(await res.json()) };
      save();
    } catch (e) {
      psaFailed.set(id, e instanceof TypeError ? 'Could not reach the PSA price server.' : e.message);
    } finally { psaBusy.delete(id); }
    return true;
  })());
  return psaBusy.get(id);
}

// Value of one graded copy, or null when there are no sales to go by.
function psaPrice(id, grade, currency) {
  const x = state.psa?.[id]?.grades[grade];
  if (!x) return null;
  return currency === 'usd' ? x.usd : state.rate ? x.usd * state.rate : null;
}

// The line under a graded price.
function psaNote(id, grade) {
  if (!id) return 'No marketplace listing to look up.';
  if (psaFailed.has(id) && !state.psa?.[id]) return psaFailed.get(id);
  if (!state.settings.psaKey && !state.psa?.[id]) return 'Add your free PSA price key in Settings.';
  if (!state.psa?.[id]) return 'Looking up PSA sales…';
  const x = state.psa[id].grades[grade];
  if (!x) return `No PSA ${grade} sales found.`;
  return `PSA ${grade} sold price${x.sales ? `, ${x.sales} sale${x.sales === 1 ? '' : 's'}` : ''}${x.last ? `, last ${x.last}` : ''}. Covers every finish in this listing.`;
}

const grading = item => item.grade ? 'PSA ' + item.grade : item.condition;

// Ungraded (condition) or PSA graded (grade), with every option on screen.
function gradePicker(item) {
  const g = item.grade || '';
  const top = [['', 'Ungraded', !g], [g || '10', 'PSA graded', !!g]].map(([v, label, on]) =>
    `<button type="button" data-grade="${v}" class="${on ? 'on' : ''}">${label}</button>`).join('');
  const grades = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n =>
    `<button type="button" data-grade="${n}" class="${g === String(n) ? 'on' : ''}">${n}</button>`).join('');
  return `<div class="choices gradetype">${top}</div>${g ? `<div class="choices grades">${grades}</div>` : conditionPicker(item.condition)}`;
}
