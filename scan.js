// Camera scanning: reads the printed card number with Tesseract (runs on the phone).
const OCR_CDN = 'https://cdn.jsdelivr.net/npm/';
let camera = null, ocrWorker = null, scanRun = 0;

function parseNumber(text) {
  // Letters O and I next to digits are misread zeros and ones.
  const clean = String(text).toUpperCase().replace(/(?<=[\d\/])O|O(?=[\d\/])/g, '0').replace(/(?<=[\d\/])I|I(?=[\d\/])/g, '1');
  const m = clean.match(/((?:TG|GG|SV|RC)?\d{1,3})\s*\/\s*((?:TG|GG|SV|RC)?\d{2,3})(?!\d)/);
  return m ? { number: m[1], total: m[2] } : null;
}

function loadScript(src, integrity) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.integrity = integrity; s.crossOrigin = 'anonymous';
    s.onload = ok;
    s.onerror = () => { s.remove(); fail(new Error('Could not load the reader')); };
    document.head.appendChild(s);
  });
}
function getReader() {
  if (!ocrWorker) ocrWorker = (async () => {
    if (!window.Tesseract) await loadScript(OCR_CDN + 'tesseract.js@5.1.1/dist/tesseract.min.js', 'sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F');
    const worker = await Tesseract.createWorker('eng', 1, {
      workerPath: OCR_CDN + 'tesseract.js@5.1.1/dist/worker.min.js',
      corePath: OCR_CDN + 'tesseract.js-core@5.1.1',
      langPath: OCR_CDN + '@tesseract.js-data/eng@1.0.0/4.0.0_best_int'
    });
    await worker.setParameters({ tessedit_char_whitelist: '0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZ', tessedit_pageseg_mode: '11' });
    return worker;
  })().catch(err => { ocrWorker = null; throw err; });
  return ocrWorker;
}

// Cuts out a rectangle, resizes it and turns it into high-contrast grey.
function prep(source, rect, outWidth, invert) {
  const [x, y, w, h] = rect;
  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = Math.round(outWidth * h / w);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
  const img = g.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let v = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 - 128) * 1.5 + 128;
    if (invert) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

// Largest centred rectangle with the shape of a card.
function cardArea(width, height) {
  const ratio = 63 / 88;
  return width / height > ratio
    ? { x: (width - height * ratio) / 2, y: 0, w: height * ratio, h: height }
    : { x: 0, y: (height - width / ratio) / 2, w: width, h: width / ratio };
}
// The number is bottom left on newer cards and bottom right on older ones.
const PARTS = [[0, 0.86, 0.55, 0.14], [0.45, 0.86, 0.55, 0.14], [0, 0.78, 1, 0.22]];
function partRect(width, height, part) {
  const a = cardArea(width, height), [x, y, w, h] = PARTS[part];
  return [a.x + a.w * x, a.y + a.h * y, a.w * w, a.h * h];
}

async function readRect(source, rect, outWidth, invert) {
  const reader = await getReader();
  const { data } = await reader.recognize(prep(source, rect, outWidth, invert));
  return parseNumber(data.text);
}

// Live video: one corner per frame.
function readNumber(source, width, height, attempt) {
  return readRect(source, partRect(width, height, attempt % PARTS.length), 1200, attempt % 6 >= 3);
}

// A still photo: the card can be anywhere, so also search the whole picture and overlapping tiles.
async function readPhoto(source, width, height, progress) {
  const jobs = [[partRect(width, height, 0), 1200], [partRect(width, height, 1), 1200],
    [[0, 0, width, height], Math.min(2000, width)]];
  for (const y of [0.625, 0.5, 0.75, 0.375, 0.25]) {
    for (const x of [0, 0.25, 0.5]) jobs.push([[width * x, height * y, width * 0.5, height * 0.25], 1400]);
  }
  for (let i = 0; i < jobs.length * 2; i++) {
    progress(i + 1, jobs.length * 2);
    const [rect, out] = jobs[i % jobs.length];
    const hit = await readRect(source, rect, out, i >= jobs.length);
    if (hit) return hit;
  }
  return null;
}

function stopCamera() {
  scanRun++;
  if (camera) camera.getTracks().forEach(t => t.stop());
  camera = null;
}
