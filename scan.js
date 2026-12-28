// Camera scanning: reads the printed card number with Tesseract (runs on the phone).
const OCR_CDN = 'https://cdn.jsdelivr.net/npm/';
let camera = null, ocrWorker = null, scanRun = 0;

function parseNumber(text) {
  const m = String(text).toUpperCase().match(/((?:TG|GG|SV|RC)?\d{1,3})\s*\/\s*((?:TG|GG|SV|RC)?\d{2,3})(?!\d)/);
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

// Cuts out part of the card, enlarges it and turns it into high-contrast grey.
function crop(source, area, part, invert) {
  const [x, y, w, h] = part;
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = Math.round(1200 * (area.h * h) / (area.w * w));
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, area.x + area.w * x, area.y + area.h * y, area.w * w, area.h * h, 0, 0, canvas.width, canvas.height);
  const img = g.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    let v = (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 - 128) * 1.5 + 128;
    if (invert) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return canvas;
}
// The number is bottom left on newer cards and bottom right on older ones.
const PARTS = [[0, 0.88, 0.55, 0.12], [0.45, 0.88, 0.55, 0.12], [0, 0.82, 1, 0.18]];

// Largest centred rectangle with the shape of a card.
function cardArea(width, height) {
  const ratio = 63 / 88;
  return width / height > ratio
    ? { x: (width - height * ratio) / 2, y: 0, w: height * ratio, h: height }
    : { x: 0, y: (height - width / ratio) / 2, w: width, h: width / ratio };
}
async function readNumber(source, width, height, attempt) {
  const reader = await getReader();
  const canvas = crop(source, cardArea(width, height), PARTS[attempt % PARTS.length], attempt % 6 >= 3);
  const { data } = await reader.recognize(canvas);
  return parseNumber(data.text);
}

function stopCamera() {
  scanRun++;
  if (camera) camera.getTracks().forEach(t => t.stop());
  camera = null;
}
