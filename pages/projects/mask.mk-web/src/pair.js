// "Pair a phone" panel: QR code + PIN for Wi-Fi, one button for USB (Android).
const $ = (id) => document.getElementById(id);

export function initPair(app) {
  const btn = $('btn-phone'), box = $('pair');
  if (!btn || !box) return;
  btn.hidden = false;
  const msg = (t, bad) => { const m = $('pair-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; };

  async function call(path) {
    const r = await fetch(path, { method: 'POST' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  }
  function show(j) {
    $('pair-pin').textContent = j.token ? `${j.token.slice(0, 4)}-${j.token.slice(4)}` : '';
    $('pair-qr').innerHTML = j.qr || '';
    $('pair-qr').hidden = !j.qr;
    $('pair-url').textContent = j.url || '';
    msg(j.ok ? '' : j.error, !j.ok);
  }
  async function open() {
    box.hidden = false; msg('Starting…');
    try { show(await call('/api/pair')); } catch (e) { msg(`Could not start pairing: ${e.message}`, true); }
  }
  btn.addEventListener('click', () => (box.hidden ? open() : (box.hidden = true)));
  $('pair-close').addEventListener('click', () => { box.hidden = true; });
  $('pair-reset').addEventListener('click', async () => {
    try { show(await call('/api/pair/reset')); msg('New PIN. Phones on Wi-Fi need to pair again.'); } catch (e) { msg(e.message, true); }
  });
  $('pair-usb').addEventListener('click', async () => {
    msg('Talking to your phone…');
    try {
      const j = await call('/api/pair/usb');
      msg(j.ok ? (j.message + (j.opened ? '' : ` ${j.usb_url}`)) : j.error, !j.ok);
    } catch (e) { msg(e.message, true); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') box.hidden = true; });

  // phone count on the button
  app.onPhones = (n) => { btn.classList.toggle('live', n > 0); btn.textContent = n > 0 ? `Phone · ${n}` : 'Phone'; };
}
