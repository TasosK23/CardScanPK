// Recognises cards away from the screen. Two small networks (models/, from CollectorVision, AGPL-3.0)
// do the work: one finds the card's four corners at any angle, one turns the flattened card into 128
// numbers, and the card whose picture gives the closest numbers is the answer. The picture window of
// each card is compared as well: on a reverse holo the shine is everywhere except there.
importScripts('vendor/ort.webgpu.min.js');
const RAW = 'https://raw.githubusercontent.com/TasosK23/CardScanPK/main/data/';
const SIZE = 448, MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
let detect, embed, cards = null, whole, window_, held = null;
const FILES = ['neural.json', 'neural.bin', 'neural_art.bin'];
ort.env.wasm.wasmPaths = new URL('vendor/', location.href).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

async function fetchFile(name) {
  const res = await fetch(RAW + name, { cache: 'no-cache' });
  if (!res.ok) throw new Error('No card index');
  return res;
}
// The card index is kept on the phone and downloaded again only when its version changes.
// `quick` starts from the saved copy without asking the internet; the app checks for new cards right after.
async function update(quick) {
  const cache = await caches.open('cardindex-v1').catch(() => null);
  const saved = async name => cache && await cache.match(RAW + name);
  let latest = null, fresh = false;
  if (!quick || !(await saved('neural.ver') && await saved('neural.json') && await saved('neural.bin') && await saved('neural_art.bin')))
    try { latest = (await (await fetchFile('neural.ver')).text()).trim(); } catch { /* offline: use what we have */ }
  const have = await saved('neural.ver');
  const version = have ? await have.text() : null;
  let [json, bin, art] = [await saved('neural.json'), await saved('neural.bin'), await saved('neural_art.bin')];
  const before = json && latest && latest !== version ? new Set((await json.clone().json()).cards.map(card => card[0])) : null;
  if (!json || !bin || !art || (latest && latest !== version)) {
    try {
      const got = await Promise.all(FILES.map(fetchFile));
      const copies = got.map(r => r.clone());
      [json, bin, art] = got; fresh = true;
      if (cache && latest) {
        for (const [i, name] of FILES.entries()) await cache.put(RAW + name, copies[i]);
        await cache.put(RAW + 'neural.ver', new Response(latest));
      }
    } catch (err) {
      if (!json || !bin || !art) throw err;
    }
  } else if (held === version) return false;
  const meta = await json.json(), blob = new Int8Array(await bin.arrayBuffer()), windows = new Int8Array(await art.arrayBuffer());
  if (meta.dim !== 128 || blob.length !== meta.cards.length * 128 || windows.length !== blob.length) throw new Error('Card index does not fit this version');
  cards = meta.cards;
  whole = measured(blob);
  window_ = measured(windows);
  held = latest || version;
  if (cache) for (const old of ['cards.bin', 'cards.ver', 'cards.json']) await cache.delete(RAW + old); // the previous matcher's files
  if (fresh && before) postMessage({ updated: true, added: cards.filter(card => !before.has(card[0])).length });
  return true;
}

function measured(vectors) {
  const lengths = new Float32Array(vectors.length / 128);
  for (let i = 0; i < lengths.length; i++) {
    let sum = 0;
    for (let k = i * 128; k < i * 128 + 128; k++) sum += vectors[k] * vectors[k];
    lengths[i] = Math.sqrt(sum) || 1;
  }
  return { vectors, lengths };
}

// Network input: picture as three planes of numbers.
function tensor(context, size) {
  const d = context.getImageData(0, 0, size, size).data, n = size * size, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++)
    for (let c = 0; c < 3; c++) x[c * n + i] = (d[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  return new ort.Tensor('float32', x, [1, 3, size, size]);
}
const canvas = (w, h) => {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  return [c, g];
};
const [frameCanvas, frame] = canvas(8, 8), [, small] = canvas(384, 384), [flatCanvas, flat] = canvas(SIZE, SIZE), [, turned] = canvas(SIZE, SIZE), [, picturePart] = canvas(SIZE, SIZE);
const run = (session, input) => session.run({ [session.inputNames[0]]: input });

// The four corners, ordered around the card with a short edge first.
function order(points) {
  // going round the middle, so that no corner is taken twice whatever the angle
  const cx = points.reduce((s, p) => s + p[0] / 4, 0), cy = points.reduce((s, p) => s + p[1] / 4, 0);
  const quad = [...points].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  const length = i => Math.hypot(quad[i][0] - quad[(i + 1) % 4][0], quad[i][1] - quad[(i + 1) % 4][1]);
  let first = 0;
  for (let i = 1; i < 4; i++) if (length(i) < length(first)) first = i;
  return [0, 1, 2, 3].map(i => quad[(i + first) % 4]);
}
// Stretches the four-cornered area of the frame into an upright square.
function flatten(pixels, width, height, quad) {
  const to = [[0, 0], [SIZE - 1, 0], [SIZE - 1, SIZE - 1], [0, SIZE - 1]], m = [];
  to.forEach(([x, y], i) => {
    const [u, v] = quad[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  });
  for (let c = 0; c < 8; c++) {                        // solve the eight equations
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    [m[c], m[best]] = [m[best], m[c]];
    if (Math.abs(m[c][c]) < 1e-9) return false;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k];
    }
  }
  const [a, b, c, d, e, f, g, h] = m.map((row, i) => row[8] / row[i]);
  const out = new ImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const z = g * x + h * y + 1;
      const sx = Math.min(width - 1.001, Math.max(0, (a * x + b * y + c) / z));
      const sy = Math.min(height - 1.001, Math.max(0, (d * x + e * y + f) / z));
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, p = (y0 * width + x0) * 4, q = p + width * 4, o = (y * SIZE + x) * 4;
      for (let k = 0; k < 3; k++)
        out.data[o + k] = (pixels[p + k] * (1 - fx) + pixels[p + 4 + k] * fx) * (1 - fy) + (pixels[q + k] * (1 - fx) + pixels[q + 4 + k] * fx) * fy;
      out.data[o + 3] = 255;
    }
  flat.putImageData(out, 0, 0);
  return true;
}

// How alike every card in an index is to what is on `context`.
async function likeness(context, index, scores) {
  const out = await run(embed, tensor(context, SIZE));
  const v = out[embed.outputNames[0]].data;
  let length = 0;
  for (let k = 0; k < 128; k++) length += v[k] * v[k];
  length = Math.sqrt(length) || 1;
  const { vectors, lengths } = index;
  for (let i = 0; i < cards.length; i++) {
    let sum = 0;
    for (let k = 0, at = i * 128; k < 128; k++) sum += v[k] * vectors[at + k];
    scores[i] += sum / (length * lengths[i]) / 2;
  }
}
// The five closest cards to the flattened card on `source`, judged on the whole of it and on its picture window.
async function closest(source) {
  const scores = new Float32Array(cards.length);
  await likeness(source.getContext('2d'), whole, scores);
  picturePart.drawImage(source, 36, 49, 376, 162, 0, 0, SIZE, SIZE);
  await likeness(picturePart, window_, scores);
  const best = [];
  for (let i = 0; i < cards.length; i++) {
    const score = scores[i];
    if (best.length === 5 && score <= best[4].score) continue;
    let p = best.length;
    while (p && best[p - 1].score < score) p--;
    best.splice(p, 0, { i, score });
    if (best.length > 5) best.pop();
  }
  return best.map(({ i, score }) => ({ id: cards[i][0], name: cards[i][1], number: cards[i][2], image: cards[i][3], score }));
}
const convincing = found => {
  const lead = found[0].score - (found.find(f => f.name !== found[0].name)?.score || 0);
  return (found[0].score >= 0.72 && lead >= 0.04) || (found[0].score >= 0.55 && lead >= 0.06);
};
let flipped = false;                                    // which way up the last card was

async function recognise(pixels, width, height) {
  frameCanvas.width = width; frameCanvas.height = height;
  frame.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer), width, height), 0, 0);
  small.drawImage(frameCanvas, 0, 0, 384, 384);
  const out = await run(detect, tensor(small, 384)), [corners, , sharpness] = detect.outputNames.map(name => out[name].data);
  const quad = order([0, 2, 4, 6].map(i => [Math.min(1, Math.max(0, corners[i])) * width, Math.min(1, Math.max(0, corners[i + 1])) * height]));
  const present = sharpness[0] >= 0.012;
  if (!present || !flatten(pixels, width, height, quad)) return { found: [], box: null, outline: false, solid: 0 };
  // the card may be upside down: try the way that worked last, then the other one
  turned.setTransform(-1, 0, 0, -1, SIZE, SIZE);
  turned.drawImage(flatCanvas, 0, 0);
  const ways = flipped ? [turned.canvas, flatCanvas] : [flatCanvas, turned.canvas];
  let found = await closest(ways[0]);
  if (!convincing(found)) {
    const other = await closest(ways[1]);
    if (other[0].score > found[0].score) { found = other; flipped = !flipped; }
  }
  const xs = quad.map(p => p[0]), ys = quad.map(p => p[1]);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  return { found, box, outline: true, solid: 1 };
}

async function model(name, providers) {
  const bytes = await (await fetch('models/' + name + '.onnx')).arrayBuffer();
  return ort.InferenceSession.create(bytes, { executionProviders: providers });
}
// The graphics chip is several times faster, but only used if it gives the same answer as the processor.
// The verdict is remembered, so that later starts load the networks once instead of twice.
const verdict = async value => {
  const cache = await caches.open('cardnet-v1').catch(() => null);
  if (!cache) return '';
  if (value !== undefined) return cache.put('graphics-verdict', new Response(value));
  return (await cache.match('graphics-verdict'))?.text() || '';
};
const both = async provider => [await model('cornelius', [provider]), await model('milo', [provider])];
async function load() {
  const known = navigator.gpu ? await verdict() : 'no';
  if (known === 'yes') try { [detect, embed] = await both('webgpu'); return; } catch { /* decide again */ }
  [detect, embed] = await both('wasm');
  if (known === 'no') return;
  try {
    const [fastDetect, fastEmbed] = await both('webgpu');
    const probe = new Float32Array(3 * SIZE * SIZE).map((_, i) => Math.sin(i * 0.013) + Math.sin(i * 0.00071));
    const input = () => new ort.Tensor('float32', probe, [1, 3, SIZE, SIZE]);
    const a = (await run(embed, input()))[embed.outputNames[0]].data, b = (await run(fastEmbed, input()))[fastEmbed.outputNames[0]].data;
    let ab = 0, aa = 0, bb = 0;
    for (let k = 0; k < 128; k++) { ab += a[k] * b[k]; aa += a[k] * a[k]; bb += b[k] * b[k]; }
    const good = ab / Math.sqrt(aa * bb) > 0.99;
    if (good) [detect, embed] = [fastDetect, fastEmbed];
    await verdict(good ? 'yes' : 'no');
  } catch { await verdict('no'); /* the processor does it */ }
}

const ready = Promise.all([load(), update(true)]).then(() => postMessage({ ready: cards.length }), err => postMessage({ failed: err.message }));

let line = ready;                                       // one picture at a time
onmessage = ({ data }) => {
  if (data.refresh) {                                   // beside the scanning, not in front of it
    ready.then(() => update()).catch(() => {}).then(() => postMessage({ refreshed: true }));
    return;
  }
  line = line.then(async () => {
    if (!cards || !embed) return;
    let answer = { found: [], box: null, outline: false, solid: 0 };
    try { answer = await recognise(data.pixels, data.width, data.height); }
    catch (err) { console.error(err); await verdict(''); }   // next start checks the graphics chip again
    postMessage({ job: data.job, ...answer });
  });
};
