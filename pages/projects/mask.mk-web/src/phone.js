// mask.mk phone tracker: runs the face (and optional arm) tracker on the phone and streams only the
// measurements to the PC app (a few hundred bytes per frame, not video). Same FaceTracker as the PC app.
import { FaceTracker } from './tracking.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('calvt.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('calvt.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// The QR code puts the PIN in the #fragment (never sent to a server); keep it and clear the address bar.
const hash = decodeURIComponent(location.hash.slice(1)).trim();
if (hash) { store.set('token', hash); history.replaceState(null, '', location.pathname); }
let token = store.get('token', '');
const local = ['localhost', '127.0.0.1'].includes(location.hostname);   // USB link: no PIN needed

const video = $('video');
const tracker = new FaceTracker(video);
let ws = null, controls = 0, sent = 0, retry = 0, rejects = 0, camState = 'off', deviceIdx = -1, devices = [], wake = null, timer = 0;

function setLink(kind, main, sub = '') {
  $('link').className = 'panel row ' + kind;
  $('link-main').textContent = main; $('link-sub').textContent = sub;
}
function render() {
  document.body.classList.toggle('nopin', !token && !local);
  if (!token && !local) return setLink('warn', 'PIN needed', 'Scan the QR code in the PC app, or type the PIN below.');
  if (rejects >= 2) return setLink('err', 'PIN not accepted', 'Scan the QR code in the PC app again (the PIN may have been reset).');
  if (!ws || ws.readyState !== 1) return setLink('warn', 'Connecting to your PC…', local ? 'Over USB' : 'Same Wi-Fi as the PC? Is the mask.mk app running?');
  if (!controls) return setLink('warn', 'Connected, waiting for the app', 'Open mask.mk on your PC.');
  setLink('ok', 'Paired with your PC', camState === 'on' ? 'Streaming tracking data' : 'Press Start camera');
}

function connect() {
  if ((!token && !local) || rejects >= 2) return render();
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws = sock;
  let opened = 0, heard = false;
  sock.onopen = () => { opened = performance.now(); retry = 0; sock.send(JSON.stringify({ type: 'hello', role: 'tracker', token })); render(); };
  sock.onmessage = (e) => {
    heard = true; rejects = 0;
    try { const m = JSON.parse(e.data); if (m.type === 'controls') { controls = m.count; render(); } } catch { /* ignore */ }
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    controls = 0;
    if (!heard && opened && performance.now() - opened < 4000 && !local) rejects++;   // dropped straight after hello: wrong PIN
    render();
    if (rejects < 2) setTimeout(connect, Math.min(5000, 800 + retry++ * 700));
  };
  sock.onerror = () => {};
}

// ---- measurements -> PC
const r3 = (n) => Math.round(n * 1000) / 1000;
const flat = (a) => (a ? a.flatMap((p) => [r3(p.x), r3(p.y), r3(p.z), r3(p.visibility ?? 1)]) : null);
function send() {
  if (!ws || ws.readyState !== 1 || ws.bufferedAmount > 65536) return;   // drop a frame rather than add lag
  let raw = null;
  if (tracker.raw) { raw = {}; for (const k in tracker.raw) raw[k] = typeof tracker.raw[k] === 'number' ? r3(tracker.raw[k]) : tracker.raw[k]; }
  ws.send(JSON.stringify({ type: 'track', raw, img: flat(tracker.poseImage), world: flat(tracker.poseWorld), fps: Math.round(tracker.fps) }));
  sent++;
}
function tick() {
  if (!tracker.running || !tracker.poll()) return;
  send();
}
setInterval(() => {
  if (camState !== 'on') return;
  $('f-fps').textContent = tracker.fps.toFixed(0);
  $('f-face').textContent = tracker.raw ? 'yes' : 'no';
  $('f-sent').textContent = sent;
  const t = $('tag'); t.hidden = false; t.textContent = tracker.raw ? 'face' : 'no face';
}, 500);

// ---- camera
async function listCameras() {
  try { devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch { devices = []; }
}
async function requestWake() {
  if (!$('opt-wake').checked || !('wakeLock' in navigator)) return;
  try { wake = await navigator.wakeLock.request('screen'); } catch { /* not allowed right now */ }
}
async function startCam() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    $('note').textContent = 'The camera needs a secure page: open the https:// link from the QR code and accept the certificate warning once.';
    return;
  }
  camState = 'starting'; $('btn-cam').textContent = 'Starting…'; $('idle').textContent = 'Loading the tracker…';
  try {
    await (tracker.fileset ? Promise.resolve() : tracker.init());
    await tracker.setPose($('opt-arms').checked ? 'lite' : null);
    const id = deviceIdx >= 0 ? devices[deviceIdx]?.deviceId : '';
    await tracker.start(id, { fps: 30, res: $('opt-hq').checked ? '720p' : '480p' });
    await listCameras();
    camState = 'on';
    $('idle').style.display = 'none';
    $('btn-cam').textContent = 'Stop camera'; $('btn-cam').classList.add('on');
    $('note').textContent = '';
    requestWake();
    clearInterval(timer); timer = setInterval(tick, 8);
  } catch (e) {
    camState = 'off'; $('btn-cam').textContent = 'Start camera'; $('idle').style.display = '';
    $('idle').textContent = 'Camera is off.';
    $('note').textContent = e?.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in the browser settings for this page.' : `Could not start the camera: ${e?.message || e}`;
  }
  render();
}
function stopCam() {
  clearInterval(timer); tracker.stop(); camState = 'off';
  wake?.release?.().catch(() => {}); wake = null;
  $('btn-cam').textContent = 'Start camera'; $('btn-cam').classList.remove('on');
  $('idle').style.display = ''; $('idle').textContent = 'Camera is off.'; $('tag').hidden = true;
  render();
}
tracker.onEnded = () => { if (camState === 'on') { stopCam(); $('note').textContent = 'The camera was taken by another app. Press Start camera again.'; } };

$('btn-cam').addEventListener('click', () => (camState === 'on' ? stopCam() : camState === 'off' ? startCam() : 0));
$('btn-flip').addEventListener('click', async () => {
  await listCameras();
  if (devices.length < 2) { $('note').textContent = 'No second camera found.'; return; }
  deviceIdx = (deviceIdx + 1) % devices.length;
  store.set('deviceIdx', deviceIdx);
  if (camState === 'on') { stopCam(); await startCam(); }
});
for (const [id, key] of [['opt-arms', 'arms'], ['opt-hq', 'hq'], ['opt-wake', 'wake']]) {
  const el = $(id); el.checked = store.get(key, el.checked);
  el.addEventListener('change', async () => {
    store.set(key, el.checked);
    if (key === 'wake') return el.checked ? requestWake() : (wake?.release?.(), wake = null);
    if (camState === 'on') { stopCam(); await startCam(); }
  });
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && camState === 'on') requestWake(); });

$('pin-in').addEventListener('input', (e) => {
  const v = e.target.value.replace(/[^a-z0-9]/gi, '').toUpperCase();
  if (v.length >= 8) { token = v.slice(0, 8); store.set('token', token); rejects = 0; e.target.blur(); ws?.close(); connect(); render(); }
});

deviceIdx = store.get('deviceIdx', -1);
render(); connect();
