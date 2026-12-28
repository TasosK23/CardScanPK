// Pure price and finish rules (no DOM, no network).
const CONDITIONS = ['Mint','Near Mint','Excellent','Good','Light Played','Played','Poor'];
const DEFAULT_PERCENT = {'Mint':100,'Near Mint':100,'Excellent':75,'Good':47,'Light Played':36,'Played':25,'Poor':19};
const FINISH_NAMES = {normal:'Normal',reverse:'Reverse holo',holo:'Holo',firstEdition:'First edition',wPromo:'W promo'};
const TCGPLAYER_KEYS = {normal:'normal',reverse:'reverse-holofoil',holo:'holofoil',firstEdition:'1st-edition'};

const words = s => String(s).replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());

// Finishes listed for one card. Each has: key, label, type, special.
function finishesOf(card) {
  const detailed = card.variants_detailed;
  if (detailed && detailed.length) {
    return detailed.map((v, i) => {
      const extra = [v.subtype, ...(v.stamp || []), v.size === 'standard' ? null : v.size, v.foil].filter(Boolean);
      const label = [FINISH_NAMES[v.type] || words(v.type), ...extra.map(words)].join(', ');
      return { key: v.variantId || 'v' + i, label, type: v.type, special: extra.length > 0, pricing: v.pricing };
    });
  }
  return Object.keys(FINISH_NAMES)
    .filter(t => card.variants && card.variants[t])
    .map(t => ({ key: t, label: FINISH_NAMES[t], type: t, special: false }));
}

// Market price of one copy, or null. A finish never borrows another finish's price.
function basePrice(card, finish, currency) {
  if (!finish) return null;
  const hasNormal = !!(card.variants && card.variants.normal);
  const own = finish.pricing;
  // Special printings (stamps, shadowless, jumbo...) only use their own price.
  const source = own || (finish.special ? null : card.pricing);
  if (!source) return null;
  if (currency === 'usd') {
    const t = source.tcgplayer;
    if (!t) return null;
    const p = t[TCGPLAYER_KEYS[finish.type]] || (own && t.marketPrice ? t : null);
    return p && p.marketPrice > 0 ? p.marketPrice : null;
  }
  const c = source.cardmarket;
  if (!c) return null;
  let value = null;
  if (finish.type === 'normal') value = c.trend;
  else if (finish.type === 'reverse') value = c['trend-holo'] || (own && !hasNormal ? c.trend : null);
  else if (finish.type === 'holo') value = hasNormal ? c['trend-holo'] : (c.trend || c['trend-holo']);
  else if (own) value = c.trend || c['trend-holo'];
  return value > 0 ? value : null;
}

function estimate(base, condition, percent) {
  return base == null ? null : base * (percent[condition] ?? 100) / 100;
}

function csvCell(value) {
  let s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

if (typeof module !== 'undefined') module.exports = { CONDITIONS, DEFAULT_PERCENT, finishesOf, basePrice, estimate, csvCell };
