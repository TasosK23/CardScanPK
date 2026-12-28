// "Update available" notice. On every release, change APP_VERSION here and version.json together.
const APP_VERSION = '2026.12.29.5';
let newVersion = null, postponed = false;

function newer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}
function showNotice() {
  document.querySelectorAll('.modal,.update-bar').forEach(el => el.remove());
  if (!newVersion) return;
  const box = document.createElement('div');
  box.className = postponed ? 'update-bar' : 'modal';
  box.innerHTML = postponed ? '<span>Update ready</span><button data-u="now">Update now</button>'
    : '<div class="mbox" role="alertdialog" aria-modal="true" aria-label="Update available"><h2>Update available</h2><p></p><button class="main" data-u="now">Update now</button><button data-u="later">Later</button></div>';
  if (!postponed) box.querySelector('p').textContent = `A newer version of CardScannerPK is ready (v${newVersion}). Your cards stay on this phone.`;
  box.onclick = ev => {
    const action = ev.target.dataset.u;
    if (action === 'now') applyUpdate();
    if (action === 'later') { postponed = true; showNotice(); }
  };
  document.body.appendChild(box);
}
async function checkUpdate(manual) {
  try {
    const res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error();
    const { version } = await res.json();
    if (version && newer(version, APP_VERSION)) {
      const fresh = newVersion !== String(version).slice(0, 20);
      newVersion = String(version).slice(0, 20);
      if (fresh || manual) postponed = false;
      if (fresh || manual) showNotice();
    } else if (manual) toast('You have the latest version');
  } catch { if (manual) toast('Could not check for updates'); }
}
async function applyUpdate() {
  try {
    // Only this app's caches: other apps live on the same web address.
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('cardscannerpk-')).map(k => caches.delete(k)));
  } catch {}
  location.reload();
}
checkUpdate(false);
setInterval(() => checkUpdate(false), 20 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(false); });
