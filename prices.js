// Pure price and finish rules (no DOM, no network).
const CONDITIONS = ['Mint','Near Mint','Excellent','Good','Light Played','Played','Poor'];
const DEFAULT_PERCENT = {'Mint':100,'Near Mint':100,'Excellent':75,'Good':47,'Light Played':36,'Played':25,'Poor':19};
const FINISH_NAMES = {normal:'Normal',reverse:'Reverse holo',holo:'Holo',firstEdition:'First edition',wPromo:'W promo'};
const TCGPLAYER_KEYS = {normal:'normal',reverse:'reverse-holofoil',holo:'holofoil',firstEdition:'1st-edition'};

const words = s => String(s).replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());

// Finishes listed for one card. Each has: key, label, type, special, and its marketplace ids.
function finishesOf(card) {
  const detailed = card.variants_detailed;
  if (detailed && detailed.length) {
    return detailed.map((v, i) => {
      const extra = [v.subtype, ...(v.stamp || []), v.size === 'standard' ? null : v.size, v.foil].filter(Boolean);
      const label = [FINISH_NAMES[v.type] || words(v.type), ...extra.map(words)].join(', ');
      return { key: v.variantId || 'v' + i, label, type: v.type, special: extra.length > 0, pricing: v.pricing, tcg: v.thirdParty && v.thirdParty.tcgplayer,
        product: v.thirdParty && v.thirdParty.cardmarket };
    });
  }
  const listed = Object.keys(FINISH_NAMES)
    .filter(t => card.variants && card.variants[t])
    .map(t => ({ key: t, label: FINISH_NAMES[t], type: t, special: false }));
  return listed.length ? listed : [{ key: 'normal', label: 'Standard', type: 'normal', special: false }];
}

// Name + number without leading zeros; must match card_key() in tools/build_variants.py.
function cardKey(name, number, total) {
  const strip = s => String(s).trim().toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, '$1');
  return plain(name) + '|' + strip(number) + '/' + strip(total);
}
// Must match plain() in tools/build_variants.py.
function plain(text) {
  return String(text).replace(/\([^)]*\)/g, '').normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Listings whose name and number exist in two different sets, so they may belong to the other card.
const SHARED_NUMBER = new Set([224679, 479818, 85820, 200967, 275062, 110424, 186024, 479803, 155599, 126194, 126195, 126196, 126197, 216699, 118852, 98400, 98010, 152840, 168219, 168222, 152844, 152841, 152845, 98328, 98325, 98326, 98338, 98375, 98323, 98324, 118827, 98376, 118826, 118856, 98197, 97985, 148342, 133813, 133814, 177167, 177166, 148347, 148349, 148348, 131698, 148339, 131695, 131697, 148351, 131696, 148340, 148350, 133815, 133816]);

// The finishes to offer. When the card database has no real finish data for a card, TCGplayer's printings replace its guess.
function choicesFor(card, data) {
  const extra = extraFinishes(card, data);
  let listed = finishesOf(card);
  const detailed = card.variants_detailed;
  const guessed = !detailed || !detailed.length || detailed.every(v => v.variantId === 'generated' && !v.pricing);
  const total = card.set && card.set.cardCount && card.set.cardCount.official;
  const prefixed = /^[A-Za-z]+\d/.test(card.localId);
  const at = n => data.base[cardKey(card.name, card.localId, n) + '|' + plain(card.set.name)];
  const printings = guessed && data && data.base && ((total && at(total)) || (prefixed && at('')));
  if (printings) {
    listed = printings.map(v => ({ key: 'tp' + v.id + v.print, label: v.print, type: 'extra', extra: true, usd: v.usd }));
  }
  const all = [...listed, ...extra.filter(e => !listed.some(l => l.key === e.key))]
    .map(f => f.extra && SHARED_NUMBER.has(Number(f.key.match(/\d+/)[0])) ? { ...f, label: f.label + ' - check set, shared number' } : f);
  // Two choices must never look the same.
  const count = {};
  all.forEach(f => { count[f.label] = (count[f.label] || 0) + 1; });
  return all.map(f => count[f.label] > 1 ? { ...f, label: `${f.label} #${f.extra ? f.key.match(/\d+/)[0] : all.indexOf(f) + 1}` } : f);
}

// Special versions that TCGdex does not list, priced from TCGplayer (US dollars).
function extraFinishes(card, data) {
  const total = card.set && card.set.cardCount && card.set.cardCount.official;
  if (!data || !total) return [];
  const known = new Set((card.variants_detailed || []).map(v => v.thirdParty && v.thirdParty.tcgplayer).filter(Boolean));
  const promo = /^[A-Za-z]+\d/.test(card.localId) ? data.cards[cardKey(card.name, card.localId, '')] : null;
  const alternate = /^\d+$/.test(card.localId) ? data.cards[cardKey(card.name, card.localId + 'A', total)] : null;
  // Numbers like RC29 are printed as RC29/RC32, so match whatever total follows.
  const start = cardKey(card.name, card.localId, '');
  const prefixed = promo === null ? [] : Object.keys(data.cards).filter(k => k !== start && k.startsWith(start)).flatMap(k => data.cards[k]);
  return [...(data.cards[cardKey(card.name, card.localId, total)] || []).filter(v => !prefixed.includes(v)), ...(alternate || []), ...(promo || []), ...prefixed].filter(v => !known.has(v.id)).map(v => ({
    key: 'tp' + v.id + v.print, label: `${v.tag || v.set} (${v.tag ? v.set + ', ' : ''}${v.print})`,
    type: 'extra', extra: true, usd: v.usd }));
}

// Other finishes sold as the same Cardmarket product (its "-holo" figures are the second, foil version).
function sharing(card, finish) {
  return finishesOf(card).filter(f => f.key !== finish.key && finish.product && f.product === finish.product);
}

// Market price of one copy, or null. A finish never borrows another finish's price.
function basePrice(card, finish, currency, usdToEur) {
  if (!finish) return null;
  if (finish.extra) {
    if (currency === 'usd') return finish.usd;
    return usdToEur ? finish.usd * usdToEur : null;
  }
  const own = finish.pricing;
  // Special printings (stamps, foil patterns, jumbo...) only use their own price.
  const source = own || (finish.special ? null : card.pricing);
  if (!source) return null;
  const shared = sharing(card, finish);
  const hasNormal = !!(card.variants && card.variants.normal);
  if (currency === 'usd') {
    const t = source.tcgplayer;
    if (!t) return null;
    let p = t[TCGPLAYER_KEYS[finish.type]];
    if (!p && own && !shared.length) {
      const all = Object.values(t).filter(x => x && typeof x === 'object');
      if (all.length === 1) p = all[0];
    }
    return p && p.marketPrice > 0 ? p.marketPrice : null;
  }
  const c = source.cardmarket;
  if (!c) return null;
  let value;
  if (finish.product && own) {
    if (finish.type === 'reverse') value = shared.length ? c['trend-holo'] : (c['trend-holo'] || c.trend);
    else if (finish.type === 'holo' && shared.some(f => f.type === 'normal')) value = c['trend-holo'];
    else value = c.trend;
  } else if (finish.type === 'reverse') value = c['trend-holo'];
  else if (finish.type === 'holo') value = hasNormal ? c['trend-holo'] : (c.trend || c['trend-holo']);
  else if (finish.type === 'normal') value = c.trend;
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
