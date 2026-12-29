// Camera helpers. Card recognition is in neural-worker.js.
let camera = null, scanRun = 0;
let opened = null, closing = 0;   // the running camera, kept a little while after you leave the scanner

// Largest centred rectangle with the shape of a card.
function cardArea(width, height) {
  const ratio = 63 / 88;
  return width / height > ratio
    ? { x: (width - height * ratio) / 2, y: 0, w: height * ratio, h: height }
    : { x: 0, y: (height - width / ratio) / 2, w: width, h: width / ratio };
}
function releaseCamera() {
  clearTimeout(closing);
  opened?.stream.getTracks().forEach(t => t.stop());
  opened = null;
}
// `keep` leaves it running for 30 seconds, so that coming back to the scanner is instant.
function stopCamera(keep) {
  scanRun++;
  camera = null;
  clearTimeout(closing);
  if (!keep || !opened) return releaseCamera();
  if (opened.caps.torch) opened.set({ torch: false });
  closing = setTimeout(releaseCamera, 30000);
}
