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

// `box` is where the card is, as fractions of the video picture. Returns "029/086" or ''.
async function readNumber(video, box) {
  const worker = await numberReader();
  const vw = video.videoWidth, vh = video.videoHeight, [x, y, w, h] = box;
  const left = Math.max(0, x * vw), top = Math.max(0, (y + h * 0.86) * vh);
  const wide = Math.min(vw - left, w * vw), high = Math.min(vh - top, h * vh * 0.15);
  if (wide < 100 || high < 20) return '';
  const canvas = document.createElement('canvas');
  canvas.width = 1400;
  canvas.height = Math.round(1400 * high / wide);
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.filter = 'grayscale(1) contrast(1.6)';
  g.drawImage(video, left, top, wide, high, 0, 0, canvas.width, canvas.height);
  const { data } = await worker.recognize(canvas);
  return parseNumber(data.text);
}
function parseNumber(text) {
  const m = text.toUpperCase().match(/((?:TG|GG|SV|RC)?\d{1,3}) ?\/ ?((?:TG|GG|SV|RC)?\d{2,3})/);
  return m ? m[1] + '/' + m[2] : '';
}
