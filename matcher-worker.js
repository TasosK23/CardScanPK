// Runs the C matcher (matcher/match.c) away from the screen, so the camera stays smooth.
const RAW = 'https://raw.githubusercontent.com/TasosK23/CardScanPK/main/data/';
let c, cards, held = null;

// The picture index is about 10 MB, so it is kept on the phone. Each time the app opens, a tiny
// version file is read and the index is downloaded again only if it changed.
async function fetchFile(name) {
  const res = await fetch(RAW + name, { cache: 'no-cache' });
  if (!res.ok) throw new Error('No card index');
  return res;
}
// `quick` starts from the saved copy without asking the internet; the app checks for new cards right after.
async function update(quick) {
  const cache = await caches.open('cardindex-v1').catch(() => null);
  const saved = async name => cache && await cache.match(RAW + name);
  let latest = null, fresh = false;
  if (!quick || !(await saved('cards.ver') && await saved('cards.json') && await saved('cards.bin')))
    try { latest = (await (await fetchFile('cards.ver')).text()).trim(); } catch { /* offline: use what we have */ }
  const have = await saved('cards.ver');
  const version = have ? await have.text() : null;
  let json = await saved('cards.json'), bin = await saved('cards.bin');
  // Which cards we had before, to report what is new.
  const before = json ? new Set((await json.clone().json()).cards.map(card => card[0])) : null;
  if (!json || !bin || (latest && latest !== version)) {
    try {
      const [j, b] = await Promise.all([fetchFile('cards.json'), fetchFile('cards.bin')]);
      const copies = [j.clone(), b.clone()];
      json = j; bin = b; fresh = true;
      if (cache && latest) {
        await cache.put(RAW + 'cards.json', copies[0]);
        await cache.put(RAW + 'cards.bin', copies[1]);
        await cache.put(RAW + 'cards.ver', new Response(latest));
      }
    } catch (err) {
      if (!json || !bin) throw err;
    }
  } else if (held === version) return false; // already loaded and still current
  const meta = await json.json(), blob = await bin.arrayBuffer();
  const count = Math.min(meta.cards.length, c.max_cards());
  if (meta.dim !== c.dim() || blob.byteLength < count * meta.dim) throw new Error('Card index does not fit this version');
  new Int8Array(c.memory.buffer, c.card_buffer(), count * meta.dim).set(new Int8Array(blob, 0, count * meta.dim));
  c.prepare(count);
  cards = meta.cards.slice(0, count);
  held = latest || version;
  if (fresh && before) postMessage({ updated: true, added: cards.filter(card => !before.has(card[0])).length });
  return true;
}

async function start() {
  const wasm = await WebAssembly.instantiate(await (await fetch('matcher.wasm')).arrayBuffer(), {});
  c = wasm.instance.exports;
  await update(true);
}

const ready = start().then(() => postMessage({ ready: cards.length }), err => postMessage({ failed: err.message }));

onmessage = async ({ data }) => {
  await ready;
  if (!cards) return;
  if (data.refresh) { await update().catch(() => {}); postMessage({ refreshed: true }); return; }
  const { pixels, job, turn = 0, thorough = true } = data;
  c.set_effort(thorough ? 1 : 0);
  const wide = data.width, high = data.height;
  new Uint8Array(c.memory.buffer, c.raw_buffer(), pixels.length).set(pixels);
  // The card may be sideways, upside down or slanted: make an upright copy, one way per turn.
  const slant = c.lean(wide, high);
  const [quarter, fine] = [[0, slant], [1, slant], [3, slant], [2, slant], [0, 0], [0, slant + 7], [0, slant - 7]][turn % 7];
  c.turn(wide, high, quarter, fine);
  const width = quarter & 1 ? high : wide, height = quarter & 1 ? wide : high;
  // where the card would be if it were held in the middle
  const tall = Math.min(height, width * 88 / 63) * 0.84;
  const guide = [(width - tall * 63 / 88) / 2, (height - tall) / 2, tall * 63 / 88, tall];
  // Find card-shaped outlines, then recognise what is inside them. The guide is the fallback.
  const count = c.locate(width, height);
  const boxes = [...new Float32Array(c.memory.buffer, c.box_buffer(), count * 5)];
  const places = [];
  for (let i = 0; i < count; i++) places.push(boxes.slice(i * 5, i * 5 + 4));
  if (guide) places.push(guide);
  // A card in a sleeve or plastic holder: the outline found is the plastic, the card sits a little inside it.
  if (count) { const [x, y, bw, bh] = places[0]; places.push([x + bw * 0.08, y + bh * 0.08, bw * 0.84, bh * 0.84]); }
  // is there really a card in view? (four unbroken sides, unlike fingers or a table)
  const solid = Math.max(0, ...places.slice(0, count).map(p => c.solid(width, height, ...p)));
  let found = [], box = count ? places[0] : null, outline = false;
  for (const [n, place] of places.entries()) {
    c.search(cards.length, width, height, ...place);
    const index = new Int32Array(c.memory.buffer, c.index_buffer(), 5);
    const score = new Float32Array(c.memory.buffer, c.score_buffer(), 5);
    const here = [...index].map((i, k) => i < 0 ? null : { id: cards[i][0], name: cards[i][1], number: cards[i][2], image: cards[i][3], score: score[k] }).filter(Boolean);
    if (here[0] && (!found[0] || here[0].score > found[0].score)) { found = here; box = place; outline = n < count || n === count + (guide ? 1 : 0); }
    if (found[0] && found[0].score >= 0.78) break; // clearly recognised, no need to try the rest
  }
  if (box) {                                   // back to where it is in the camera's picture
    const angle = (quarter * 90 + fine) * Math.PI / 180;
    const [x, y, w, h] = box, dx = x + w / 2 - width / 2, dy = y + h / 2 - height / 2;
    const [bw, bh] = quarter & 1 ? [h, w] : [w, h];
    box = [wide / 2 + dx * Math.cos(angle) - dy * Math.sin(angle) - bw / 2,
      high / 2 + dx * Math.sin(angle) + dy * Math.cos(angle) - bh / 2, bw, bh];
  }
  postMessage({ job, found, box, outline, solid });
};
