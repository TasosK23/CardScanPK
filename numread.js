// Reads the collector number ("029/086") printed at the bottom of a card, for cards whose art the
// camera cannot make out (foil shine, poor light). The text reader is Tesseract (ocr/, Apache 2.0),
// loaded only when the scanner is opened.
let reader = null;
function numberReader() {
  return reader ??= new Promise((ok, fail) => {
    const script = document.createElement('script');
    script.src = 'ocr/tesseract.min.js';
    script.onload = ok;
    script.onerror = fail;
    document.head.appendChild(script);
  }).then(async () => {
    const here = new URL('ocr/', location.href).href;
    const worker = await Tesseract.createWorker('eng', 1, { workerPath: here + 'worker.min.js',
      corePath: here + 'tesseract-core-simd-lstm.wasm.js', langPath: here.slice(0, -1), workerBlobURL: false });
    await worker.setParameters({ tessedit_char_whitelist: '0123456789/ TGSWHVPRC', tessedit_pageseg_mode: '11' });
    return worker;
  }).catch(err => { reader = null; throw err; });
}

// `area` is [left, top, width, height] in the video's own pixels. `look` picks how the picture is
// cleaned up first: shine and patterns that hide the digits one way often leave them clear another.
async function readNumber(video, area, look = 0) {
  const worker = await numberReader();
  const vw = video.videoWidth, vh = video.videoHeight;
  const left = Math.max(0, area[0]), top = Math.max(0, area[1]);
  const wide = Math.min(vw - left, area[2]), high = Math.min(vh - top, area[3]);
  if (wide < 100 || high < 20) return '';
  const canvas = document.createElement('canvas');
  canvas.width = 1400;
  canvas.height = Math.round(1400 * high / wide);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(video, left, top, wide, high, 0, 0, canvas.width, canvas.height);
  clean(g, canvas.width, canvas.height, look % 3);
  const { data } = await worker.recognize(canvas);
  return parseNumber(data.text);
}
// 0: grey with more contrast. 1: each dot against its surroundings, for dark print. 2: the same for light print.
function clean(g, w, h, look) {
  const picture = g.getImageData(0, 0, w, h), d = picture.data, grey = new Uint8Array(w * h);
  let low = 255, high = 0;
  for (let i = 0; i < w * h; i++) {
    const v = grey[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++)
    for (let x = 0, row = 0; x < w; x++) {
      row += grey[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  const r = 24;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = (grey[i] - low) * 255 / Math.max(1, high - low);
      if (look) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
        const mean = (sums[y1 * (w + 1) + x1] - sums[y0 * (w + 1) + x1] - sums[y1 * (w + 1) + x0] + sums[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
        v = (look === 1 ? grey[i] < mean - 22 : grey[i] > mean + 22) ? 0 : 255;
      }
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
    }
  g.putImageData(picture, 0, 0);
}
function parseNumber(text) {
  const m = text.toUpperCase().match(/((?:TG|GG|SV|RC)?\d{1,3}) ?\/ ?((?:TG|GG|SV|RC)?\d{2,3})/);
  return m ? m[1] + '/' + m[2] : '';
}
