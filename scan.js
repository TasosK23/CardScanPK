// Camera helpers. Card recognition is in matcher/match.c and matcher-worker.js.
let camera = null, scanRun = 0;

// Largest centred rectangle with the shape of a card.
function cardArea(width, height) {
  const ratio = 63 / 88;
  return width / height > ratio
    ? { x: (width - height * ratio) / 2, y: 0, w: height * ratio, h: height }
    : { x: 0, y: (height - width / ratio) / 2, w: width, h: width / ratio };
}
function stopCamera() {
  scanRun++;
  if (camera) camera.getTracks().forEach(t => t.stop());
  camera = null;
}
