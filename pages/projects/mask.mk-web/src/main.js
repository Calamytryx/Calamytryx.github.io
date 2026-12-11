import * as THREE from 'three';
import { Stage, CAMERA_PRESETS } from './scene.js';
import { Avatar } from './model.js';
import { FaceTracker, PoseFilter } from './tracking.js';
import { defaultSkin, skinFromFile, storeSkin, storedSkin, clearStoredSkin } from './skin.js';
import { loadSettings, saveSettings, mergeImported, DEFAULTS } from './settings.js';
import { createCloud } from './cloud.js';
import { CloudLink } from './relay.js';
import { isDefaultRig } from './facerig.js';
import { buildGui } from './ui.js';
import { Mic, MouthGate, FaceMouthGate } from './audio.js';
import { FaceEditor } from './editor.js';
import { FaceStudio } from './studio.js';
import { autoPatches, defaultSkinPatches } from './faces.js';
import { drawOverlay, drawBody } from './overlay.js';
import { ArmFilter } from './arms.js';
import { PosePlayer, POSES } from './poses.js';
import { Background, loadBackgroundFile, saveBackgroundFile } from './background.js';
import { fetchState, fetchBackground, uploadBackground, deleteBackground, Link, packPose } from './sync.js';
import { skinFromDataURL } from './skin.js';
import { PhoneSource } from './phone-source.js';
import { initPair } from './pair.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// /overlay = the OBS Browser Source: no UI, no webcam, just the model driven by the control page.
const OVERLAY = location.pathname.startsWith('/overlay') || params.has('overlay');
// /overlay?key=… is a signed-in user's overlay on the hosted site (the key is secret, per user).
const OVERLAY_KEY = OVERLAY && /^[0-9a-f]{32}$/.test(params.get('key') || '') ? params.get('key') : null;
// Running from the local server (the mask.mk desktop app), which also stores shared state.
const LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
// A browser that had an overlay key before this visit may already have OBS set up (see connectLink).
const HAD_OVERLAY_KEY = (() => { try { return !!localStorage.getItem('mcvt.overlayKey'); } catch { return false; } })();
// Hosted overlays: how long to stay in Realtime with no control page around, then how long to sleep between checks.
const OVERLAY_IDLE = 5 * 60e3, OVERLAY_CHECK = 15e3, OVERLAY_SLEEP = 60e3;
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Resolves once the browser has drawn the page (or soon, if the tab is hidden).
const nextPaint = () => Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(150)]);
// Phones and tablets: touch-first and less GPU to spare.
const IS_PHONE = !!(navigator.userAgentData?.mobile ?? /Android|iPhone|iPod|Mobile/i.test(navigator.userAgent))
  || (matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820);

function readOverlayCache() {
  try { return JSON.parse(localStorage.getItem(`mcvt.overlay.${OVERLAY_KEY}`)); } catch { return null; }
}

class App {
  async init() {
    this.overlay = OVERLAY;
    if (OVERLAY) document.body.classList.add('overlay-mode');
    // Supabase Realtime (config.js), only to connect this page to the OBS overlay on the hosted site.
    this.cloud = await createCloud();
    // The local server holds the shared state so the OBS overlay sees the same setup.
    this.serverSync = LOCAL_SERVER && !OVERLAY_KEY;
    if (this.serverSync && !this.overlay) initPair(this);   // phone pairing needs the local server
    // After an import/reset the local copy is newer, so it wins once.
    const preferLocal = sessionStorage.getItem('mcvt.preferLocal') === '1';
    sessionStorage.removeItem('mcvt.preferLocal');
    const server = preferLocal || !this.serverSync ? null : await fetchState();
    // A keyed overlay shows the last avatar it was sent until the control page connects.
    const remote = server || (OVERLAY_KEY ? readOverlayCache() : null);
    const firstVisit = !OVERLAY && !remote && localStorage.getItem('mcvt.settings.v1') === null;
    this.settings = remote?.settings ? mergeImported(remote.settings) : (OVERLAY ? DEFAULTS() : loadSettings());
    if (server?.settings && !OVERLAY) saveSettings(this.settings);
    if (firstVisit && IS_PHONE) {
      // Phones: start light. Everything can be turned back up under Performance and Arm tracking.
      const s = this.settings;
      s.arms.quality = 'lite';
      Object.assign(s.perf, { bodyEvery: 3, renderScale: 0.75, shadowSize: 1024 });
      s.lighting.shadows = false;
      s.tracking.previewSize = 'small';
      saveSettings(s);
      this.phoneDefaults = true;
    }

    this.stage = new Stage($('stage'));
    this.avatar = new Avatar();
    this.stage.scene.add(this.avatar.root);
    this.stage.scene.add(this.avatar.nametag.group);
    this.tracker = new FaceTracker($('video'));
    this.tracker.onEnded = () => this.reconnectCamera();
    this.phone = new PhoneSource();     // a phone streaming its own tracking results (wins over the webcam while live)
    this.phoneCount = 0;
    this.filter = new PoseFilter();
    this.armFilter = new ArmFilter();
    this.poses = new PosePlayer();
    this.mic = new Mic();
    this.gate = new MouthGate();
    this.faceGate = new FaceMouthGate();
    this.overlays = 0;

    // Background: server copy first; otherwise the browser's own copy (and share it).
    this.bg = new Background($('bg'));
    // Backgrounds stay in this browser (and the local server).
    const serverBg = preferLocal || !this.serverSync ? null : await fetchBackground();
    if (serverBg) await this.bg.setFile(serverBg, !OVERLAY).catch(() => {});
    else if (!OVERLAY) {
      const local = await loadBackgroundFile();
      if (local) {
        await this.bg.setFile(local, false).catch(() => {});
        if (this.serverSync) uploadBackground(local).catch(() => {});
      }
    }
    // Skin: same idea.
    if (remote?.skin && DATA_IMAGE.test(remote.skin)) {
      try { this.skin = await skinFromDataURL(remote.skin); if (!OVERLAY) storeSkin(remote.skin); } catch { this.skin = null; }
    }
    this.skin ||= (OVERLAY ? null : await storedSkin()) || await defaultSkin();
    if (!OVERLAY) this.defaultSkinURL = (await defaultSkin()).dataURL;   // to recognise it when saved elsewhere
    if (!this.settings.face.patches) this.regenerateFaces(true);
    if (!OVERLAY) this.fitDefaultFace();   // the overlay can't tell the default skin: it shows what it's sent
    if (firstVisit) this.newInstallDefaults();
    if (!OVERLAY) { this.editor = new FaceEditor(this); this.studio = new FaceStudio(this); }
    this.rebuildModel();
    this.built = true;
    this.applyLighting();
    this.applyScene();
    this.stage.setCamera(this.settings.scene.camera || CAMERA_PRESETS.upper);

    this.connectLink();
    this.last = this.lastRender = this.lastPoseSent = this.lastAnimFrame = performance.now();
    this.renderCount = 0; this.renderFps = 0; this.fpsT = this.last;
    this.applyPerf();
    this.stage.renderer.setAnimationLoop(() => this.frame());
    if (OVERLAY) {   // the overlay only draws what the control page sends
      // OBS keeps browser sources running, overnight too. With no control page around, leave
      // Realtime (it caps open connections) and look in again every minute.
      setInterval(() => {
        if (!(this.link instanceof CloudLink) || !this.controlAway) return;
        if (performance.now() - this.controlAway < (this.dozing ? OVERLAY_CHECK : OVERLAY_IDLE)) return;
        this.dozing = true;
        this.link.close();
        this.link = null;
        this._linkT = setTimeout(() => this.connectLink(), OVERLAY_SLEEP);
      }, 5000);
      return;
    }

    import('../config.js').then((c) => { if (c.default?.version) $('version').textContent = `v${c.default.version}`; }).catch(() => {});
    this.stage.controls.addEventListener('end', () => { this.settings.scene.camera = this.stage.getCamera(); this.save(); });
    this.stage.controls.addEventListener('change', () => {
      const now = performance.now();
      if (this.overlays && now - (this._camSent || 0) > 40) { this._camSent = now; this.link?.send({ type: 'camera', camera: this.stage.getCamera() }); }
    });
    this.gui = buildGui(this);
    this.setupInput();
    this.setupBackgroundTicks();
    this.status('Ready. Press Start webcam at the top.', 'warn');
    if (this.phoneDefaults) this.toast('Phone detected: using lighter settings (Lite arm tracking). Change them under Performance');
    if (preferLocal) this.pushState();

    // Load the tracking model in the background so the page appears immediately.
    // Turn the webcam/mic back on if they were on last time.
    if (this.settings.tracking.autoStart || new URLSearchParams(location.search).has('autostart')) this.startCamera();
    if (this.settings.audio.autoStart) this.startMic();
  }

  // ---------------------------------------------------------------- OBS link
  /**
   * The live link to OBS: the user's own Realtime channel + direct WebRTC when signed in
   * (relay.js), the local server's WebSocket when running locally (sync.js), or none.
   */
  connectLink() {
    clearTimeout(this._linkT);
    this.link?.close();
    this.link = null;
    this.overlays = 0;
    // Hosted: the control page only joins Realtime once this browser has used OBS (it caps open connections).
    const key = this.overlay ? OVERLAY_KEY : (this.hostedObs && (this.obsUsed || HAD_OVERLAY_KEY) ? this.overlayKey : null);
    const role = this.overlay ? 'overlay' : 'control';
    if (key && this.cloud) {
      this.link = new CloudLink(this.cloud.client, key, role, (m) => this.onLink(m));
      if (this.overlay) this.controlAway = performance.now();
      // shortcut: browsers from before the obsUsed flag look for an OBS overlay for 90 s (longer than a sleeping overlay's minute); drop this once they've had time to visit.
      else if (!this.obsUsed) this._linkT = setTimeout(() => { if (!this.obsUsed) { this.link?.close(); this.link = null; this.obsStatus?.(); } }, 90e3);
    } else if (this.serverSync) this.link = new Link(role, (m) => this.onLink(m));
    else if (this.overlay) console.warn(OVERLAY_KEY ? 'The OBS link is not set up on this site' : 'This overlay link has no key: copy it again from the control page');
    if (!this.overlay) { this.obsStatus?.(); this.pushState(true); }
  }

  /** Where tracking comes from right now: a live phone, else this PC's webcam. */
  get src() { return this.phone.live ? this.phone : this.tracker; }

  onLink(m) {
    const local = this.link instanceof Link;
    if (!this.overlay) {
      if (m.type === 'track') { this.phone.push(m); return; }
      if (m.type === 'trackers') { this.phoneCount = m.count; this.onPhones?.(m.count); return; }
      if (m.type === 'open') this.pushState(true);              // (re)connected: make sure the other side is current
      if (m.type === 'overlays') {
        if (m.count > this.overlays) this.pushState(true);
        if (m.count) this.obsUsed = true;
        this.overlays = m.count;
      }
      if (m.type === 'closed' && local) this.overlays = 0;      // (a direct WebRTC link survives a channel hiccup)
      this.obsStatus?.();
      return;
    }
    switch (m.type) {
      case 'open':
        // Catch up on anything that changed while disconnected.
        if (local) this.queue(async () => { const st = await fetchState(); if (st) await this.applyRemoteState(st); await this.refreshRemoteBackground(); });
        break;
      case 'state': this.queue(async () => { await this.applyRemoteState(m.state); this.cacheOverlayState(m.state); }); break;
      case 'background': if (local) this.queue(() => this.refreshRemoteBackground()); break;
      case 'camera': if (m.camera) this.stage.setCamera(m.camera); break;
      case 'pose': this.remotePose = m; break;
      case 'controls':
        this.controlAway = m.count ? 0 : this.controlAway || performance.now();
        if (m.count) this.dozing = false;
        break;
    }
  }

  /** A keyed overlay remembers the last avatar, so OBS shows it straight away next time. */
  cacheOverlayState(state) {
    if (!OVERLAY_KEY) return;
    clearTimeout(this._cacheT);
    this._cacheT = setTimeout(() => {
      try { localStorage.setItem(`mcvt.overlay.${OVERLAY_KEY}`, JSON.stringify(state)); } catch { /* full: fine */ }
    }, 1000);
  }
  queue(fn) { this._q = (this._q || Promise.resolve()).then(fn).catch((e) => console.warn(e)); }

  async applyRemoteState(state) {
    if (!state?.settings) return;
    const next = mergeImported(state.settings);
    let skinChanged = false;
    if (state.skin && DATA_IMAGE.test(state.skin) && state.skin !== this.skin?.dataURL) {
      this.skin = await skinFromDataURL(state.skin);
      skinChanged = true;
    }
    const key = (s) => JSON.stringify([s.model, s.face, s.skin.arms]);
    const rebuild = skinChanged || key(next) !== key(this.settings);
    const camChanged = JSON.stringify(next.scene.camera) !== JSON.stringify(this.settings.scene.camera);
    this.settings = next;
    if (rebuild) this.rebuildModel(); else this.avatar.settings = next;
    this.applyLighting(); this.applyScene(); this.applyPerf();
    if (camChanged && next.scene.camera) this.stage.setCamera(next.scene.camera);
  }

  async refreshRemoteBackground() {
    const blob = await fetchBackground();
    if (blob) await this.bg.setFile(blob, false); else await this.bg.clearFile();
    this.applyScene();
  }

  /** Send settings + skin to OBS overlays (and the local server, which saves them). */
  pushState(now = false) {
    if (this.overlay || !this.link) return;
    clearTimeout(this._pushT);
    const go = () => this.link?.send({ type: 'state', state: { settings: this.settings, skin: this.skin.dataURL } });
    if (now) go(); else this._pushT = setTimeout(go, 250);
  }

  /** Hosted site: OBS connects through Supabase Realtime, using this browser's own secret key. */
  get hostedObs() { return !!this.cloud && !this.serverSync; }
  /** This browser has copied an overlay URL or had an overlay connect: keep the hosted link open. */
  get obsUsed() { try { return localStorage.getItem('mcvt.obsUsed') === '1'; } catch { return false; } }
  set obsUsed(v) { try { localStorage.setItem('mcvt.obsUsed', v ? '1' : '0'); } catch { /* storage blocked */ } }
  /** This browser's secret OBS overlay key: made once and kept in this browser. */
  get overlayKey() {
    let k = null;
    try { k = localStorage.getItem('mcvt.overlayKey'); } catch { /* storage blocked */ }
    if (!/^[0-9a-f]{32}$/.test(k || '')) {
      k = crypto.randomUUID().replaceAll('-', '');
      try { localStorage.setItem('mcvt.overlayKey', k); } catch { /* storage blocked */ }
    }
    return k;
  }
  /** The OBS overlay URL, and copying it. Hosted site: a secret link for this browser. */
  get overlayUrl() {
    // Hosted: no key until the URL is first copied, so later visits don't look for an overlay that can't exist.
    if (this.hostedObs) return this.obsUsed || HAD_OVERLAY_KEY ? `${location.origin}/overlay?key=${this.overlayKey}` : '';
    return this.serverSync ? `${location.origin}/overlay` : '';
  }
  /** A new secret link (if the old one leaked). The old link stops working. */
  newOverlayLink() {
    if (!confirm('Make a new OBS overlay link? The old link stops working, so you\'ll need to paste the new one into OBS.')) return;
    try { localStorage.removeItem('mcvt.overlayKey'); } catch { /* storage blocked */ }
    this.connectLink();
    this.obsStatus?.();
    this.copyOverlayUrl();
  }
  async copyOverlayUrl() {
    if (this.hostedObs && !this.obsUsed) {
      this.obsUsed = true;
      if (!this.link) this.connectLink();
    }
    const url = this.overlayUrl;
    if (!url) return this.toast('The OBS overlay isn\'t available on this site. Run the mask.mk desktop app', true);
    try { await navigator.clipboard.writeText(url); this.toast('Copied. In OBS add a Browser source and paste it. Keep this link private'); }
    catch { prompt('Copy this URL into an OBS Browser source:', url); }
  }

  /**
   * Browsers stop or slow animation frames when the window is minimised or covered (e.g. by OBS).
   * A worker timer keeps tracking and sending poses to OBS whenever animation frames stall.
   * (Not document.hidden: Electron keeps that false when the window is minimised, since backgroundThrottling is off.)
   */
  setupBackgroundTicks() {
    const src = 'setInterval(()=>postMessage(0),1000/30);';
    this.ticker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    this.ticker.onmessage = () => { if (performance.now() - this.lastAnimFrame > 100) this.frame(true); };
  }

  frame(background = false) {
    const now = performance.now();
    if (this.overlay) return this.overlayFrame(now);
    if (!background) this.lastAnimFrame = now;
    const hidden = document.hidden || background;
    // Tracking runs every display frame, so no webcam frames are missed even when rendering is capped.
    const trk = this.src, fromPhone = trk === this.phone;
    if (trk.running && trk.poll(hidden)) this.freshTrack = true;
    document.body.classList.toggle('phone-on', fromPhone);
    // First start: keep "please wait" up until a webcam frame has actually been tracked.
    if (this.busyWait && (this.tracker.seq > this.busyWait.seq || now > this.busyWait.until || !this.tracker.running)) {
      this.camWarm = this.tracker.seq > this.busyWait.seq;
      this.busyWait = null;
      this.hideBusy();
    }
    if (!hidden && this.overCap(now)) return;   // the cap limits drawing; hidden frames only track and send to OBS
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const fresh = this.freshTrack;
    this.freshTrack = false;
    let pose = this.filter.update(trk.running ? trk.raw : null, this.settings, dt, now, trk.seq);
    pose.arms = this.armFilter.update(trk.running ? trk.poseImage : null, trk.poseWorld, this.settings, dt);
    if (trk.running) {
      const seen = !!trk.raw;
      const armsTxt = this.settings.arms.enabled
        ? ` · arms: ${[pose.arms.left.seen && 'L', pose.arms.right.seen && 'R'].filter(Boolean).join(' ') || 'out of view'}` : '';
      const msg = seen ? `${fromPhone ? 'Phone' : 'Tracking'} · ${trk.fps.toFixed(0)} fps${armsTxt}`
        : pose.lost ? 'Face lost: holding the last pose until it comes back' : 'No face found. Check lighting and look at the camera.';
      this.status(msg, seen ? 'ok' : 'warn', true);
      if (fresh && !hidden && !fromPhone) this.drawPreview(pose);
    }
    this.updateMouth(pose, now, dt);
    pose = this.autoBlink(pose, now);
    pose = this.poses.apply(pose, this.settings, dt, now / 1000);
    const forced = this.editor.previewState();
    if (forced) pose = { ...pose, blinkR: forced.eyeR, blinkL: forced.eyeL, mouthLevel: forced.mouth, talk: 0 };
    pose = this.studio.apply(pose);   // the Face designer's test sliders, while it's open
    // Stream the pose to OBS overlays (at most ~60 times a second).
    if (this.overlays && now - this.lastPoseSent > 15) { this.lastPoseSent = now; this.link?.send(packPose(pose)); }
    if (hidden) return;   // nobody can see this window: skip drawing, keep tracking
    this.avatar.update(pose, this.settings);
    this.avatar.updateNametag(this.stage.camera, this.settings);
    this.stage.render();
    this.studio.draw();
    this.countFps(now);
  }

  /** True when drawing now would exceed Max render FPS (the overlay gets it from the control page's settings). */
  overCap(now) {
    const cap = this.settings.perf.fpsCap;
    if (!cap) return false;
    const interval = 1000 / cap, elapsed = now - this.lastRender;
    if (elapsed < interval - 0.5) return true;
    // Step by exactly one interval so the average hits the cap on any refresh rate
    // (now - elapsed % interval overshot: a frame just under one interval didn't advance the clock).
    this.lastRender = elapsed > interval * 2 ? now : this.lastRender + interval;
    return false;
  }

  /** OBS overlay: animate the model from the latest pose the control page sent. */
  overlayFrame(now) {
    if (this.overCap(now)) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const r = this.remotePose;
    const p = (this._rp ||= {
      headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, blinkL: false, blinkR: false, mouthLevel: 0, talk: 0, t: 0, expr: {},
      arms: { left: { q: new THREE.Quaternion(), qe: new THREE.Quaternion(), w: 0, seen: false }, right: { q: new THREE.Quaternion(), qe: new THREE.Quaternion(), w: 0, seen: false } },
    });
    p.t += dt;
    if (r) {
      // Relayed poses arrive a few times a second: ease towards them instead of jumping.
      const k = r.relayed ? 1 - Math.exp(-dt / 0.09) : 1;
      for (const key of ['headYaw', 'headPitch', 'headRoll', 'lean', 'talk']) p[key] += ((r[key] || 0) - p[key]) * k;
      for (const key of ['blinkL', 'blinkR', 'mouthLevel']) p[key] = r[key];
      for (const key in r.expr) p.expr[key] = (p.expr[key] || 0) + (r.expr[key] - (p.expr[key] || 0)) * k;
      for (const side of ['left', 'right']) {
        const src = r.arms?.[side], dst = p.arms[side];
        if (!src) { dst.w = 0; continue; }
        const q = (this._tq ||= new THREE.Quaternion());
        dst.q.slerp(q.fromArray(src.q), k); dst.qe.slerp(q.fromArray(src.qe), k);
        dst.w += (src.w - dst.w) * k; dst.seen = src.seen;
      }
    }
    this.avatar.update(p, this.settings);
    this.avatar.updateNametag(this.stage.camera, this.settings);
    this.stage.render();
  }

  countFps(now) {
    this.renderCount++;
    if (now - this.fpsT < 500) return;
    this.renderFps = (this.renderCount * 1000) / (now - this.fpsT);
    this.renderCount = 0; this.fpsT = now;
    const el = $('fps');
    if (!this.settings.perf.showFps) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const t = this.tracker, cam = t.cameraInfo;
    const parts = [`Render <b>${this.renderFps.toFixed(0)}</b> fps`];
    if (t.running) {
      parts.push(`Tracking <b>${t.fps.toFixed(0)}</b> fps`);
      if (cam) parts.push(`Webcam ${cam.width}×${cam.height} @ ${Math.round(cam.fps)}`);
      parts.push(`Face ${t.faceMs.toFixed(1)} ms` + (t.pose ? ` · Body ${t.poseMs.toFixed(1)} ms` : ''));
    }
    el.innerHTML = parts.join('<span class="sep">|</span>');
  }

  /** Apply the Performance settings that don't need a restart. */
  applyPerf() {
    const p = this.settings.perf;
    this.stage.setRenderScale(p.renderScale);
    this.tracker.bodyEvery = Math.max(1, p.bodyEvery | 0);
    if (!p.showFps) $('fps').style.display = 'none';
  }

  /** One click: the cheap options for slower PCs. */
  fastPreset() {
    const s = this.settings;
    Object.assign(s.perf, { bodyEvery: 3, renderScale: 0.75, shadowSize: 1024, showFps: true });
    s.arms.quality = 'lite';
    s.lighting.shadows = false;
    s.tracking.overlay = s.tracking.overlay === 'mesh' ? 'contours' : s.tracking.overlay;
    this.applyPerf(); this.applyLighting(); this.applyArms(); this.save();
    for (const c of this.gui.controllersRecursive()) c.updateDisplay();
    this.toast('Fast preset applied: Lite body tracker, body every 3rd frame, 75% resolution, no shadows');
  }

  // ---------------------------------------------------------------- model / scene
  rebuildModel() {
    this.avatar.build(this.skin, this.settings);
    this.editor?.refresh();
  }
  /** Re-guess the expression faces from the skin (unless the user has painted their own). */
  /** Is this the default skin (also when it was saved in the browser)? */
  isDefaultSkin(skin) { return !!skin && (skin.isDefault || (!!this.defaultSkinURL && skin.dataURL === this.defaultSkinURL)); }
  /** New installs (and Reset everything) start with these on; settings saved by older versions keep them off. */
  newInstallDefaults() {
    const rig = this.settings.face.rig;
    rig.useEyes = rig.useMouth = false;   // mask.mk starts with its own painted faces (Avatar > Expressions); the Face designer is opt-in
    this.settings.model.hair = true;
  }
  /** The default skin's Default face (its eyes and mouth painted out) belongs to that skin, unless it was edited. */
  fitDefaultFace() {
    const P = this.settings.face.patches, def = defaultSkinPatches().designed;
    if (this.isDefaultSkin(this.skin)) P.designed ||= def;
    else if (JSON.stringify(P.designed) === JSON.stringify(def)) delete P.designed;
  }
  regenerateFaces(force = false) {
    const f = this.settings.face;
    if (!force && !f.autoGenerated) return false;
    // The default skin has hand-painted faces; any other skin gets faces guessed from it.
    f.patches = this.isDefaultSkin(this.skin) ? defaultSkinPatches() : autoPatches(this.skin, this.settings.model.showOuter);
    f.autoGenerated = true;
    this.avatar.invalidateFaces();   // head is rebuilt on the next frame
    this.save();
    return true;
  }
  applyLighting() { this.stage.applyLighting(this.settings); }
  applyScene() {
    // In OBS the background is usually transparent so the model sits on top of your scene.
    const s = this.settings;
    // ?green: the output window, captured as a window, where green + Chroma Key is reliable and transparency isn't.
    const eff = this.overlay && s.obs.transparent ? { ...s, scene: { ...s.scene, background: params.has('green') ? 'green' : 'transparent' } } : s;
    this.stage.applyScene(eff);
    this.bg?.apply(eff.scene);
    if (this.overlay) { this.stage.controls.enabled = false; return; }
    const tr = this.settings.tracking, pv = $('preview');
    pv.style.display = this.tracker?.running && tr.showPreview ? 'block' : 'none';
    pv.classList.toggle('mirror', tr.mirror);
    pv.classList.toggle('keep', tr.previewOnStream);
    pv.style.width = { small: '220px', medium: '320px', large: '440px' }[tr.previewSize] || '320px';
    if (this.tracker && !tr.showPreview) $('overlay').getContext('2d').clearRect(0, 0, 1e4, 1e4);
  }
  setView(name) {
    this.stage.setCamera(CAMERA_PRESETS[name]);
    this.settings.scene.camera = this.stage.getCamera();
    this.save();
  }
  save() {
    if (this.overlay) return;
    saveSettings(this.settings);
    this.pushState();
    $('preview').classList.toggle('mirror', this.settings.tracking.mirror);
  }

  // ---------------------------------------------------------------- skins
  setSkin(skin, label) {
    this.skin = skin;
    // The default design only fits the default skin: loading another one turns it off, unless the design was edited.
    const rig = this.settings.face.rig;
    if (!this.isDefaultSkin(skin) && isDefaultRig(rig)) { rig.useEyes = rig.useMouth = false; this.rigCtrls?.forEach((c) => c.updateDisplay()); }
    storeSkin(skin.dataURL);
    const regenerated = this.regenerateFaces();
    this.fitDefaultFace();
    this.rebuildModel();
    this.save();
    this.toast(`${label} loaded${skin.slim ? ' (slim arms detected)' : ''}${regenerated ? '' : '. Your painted faces were kept'}`);
    this.blinkTip();
  }
  /** After a skin change, a corner tip: the blink face is guessed from the skin and may not fit it. */
  blinkTip() {
    $('blink-tip').classList.add('show');
    clearTimeout(this._tipT);
    this._tipT = setTimeout(() => $('blink-tip').classList.remove('show'), 10000);
  }
  pickSkinFile() { $('file-skin').click(); }

  // ---------------------------------------------------------------- background image
  pickBackgroundFile() { $('file-bg').click(); }
  async setBackgroundFile(file) {
    try {
      await this.bg.setFile(file);
      if (this.serverSync) uploadBackground(file).catch((e) => this.toast(`OBS won't get this background: ${e.message}`, true));
      this.settings.scene.background = 'image';
      this.applyScene(); this.save(); this.refreshGui();
      this.toast(this.hostedObs
        ? `Background set to ${file.name || 'image'}. It's kept in this browser only, not in OBS: add your background in OBS behind the overlay`
        : `Background set to ${file.name || 'image'}`);
    } catch (e) { this.toast(`Could not use that background: ${e.message}`, true); }
  }
  async removeBackground() {
    await this.bg.clearFile();
    if (this.serverSync) await deleteBackground();
    this.settings.scene.bgUrl = '';
    this.settings.scene.background = 'color';
    this.applyScene(); this.save(); this.refreshGui();
    this.toast('Background image removed');
  }
  refreshGui() { for (const c of this.gui?.controllersRecursive() ?? []) c.updateDisplay(); }

  /** Dropped/picked image: a skin if it has skin dimensions, otherwise a background. */
  async loadImageFile(file) {
    if (file.name.endsWith('.json')) return this.applyImported(file);
    if (file.type.startsWith('video/')) return this.setBackgroundFile(file);
    try { this.setSkin(await skinFromFile(file), file.name); }
    catch (e) {
      if (/Not a Minecraft skin/.test(e.message)) return this.setBackgroundFile(file);
      this.toast(e.message, true);
    }
  }
  async loadSkinFile(file) {
    try { this.setSkin(await skinFromFile(file), file.name); } catch (e) { this.toast(e.message, true); }
  }
  async resetSkin() { clearStoredSkin(); this.skin = await defaultSkin(); this.regenerateFaces(); this.fitDefaultFace(); this.rebuildModel(); this.save(); this.toast('Using the default skin'); this.blinkTip(); }

  // ---------------------------------------------------------------- webcam
  async toggleCamera() { if (this.tracker.running) this.stopCamera(); else this.startCamera(); }
  async startCamera() {
    if (this.camStarting) return false;
    this.camStarting = true;
    const first = !this.camWarm;
    this.setCamButton();
    try {
      this.status('Starting webcam…', 'warn');
      if (first) {
        // The first start loads and warms up face tracking, which can freeze a phone for a few
        // seconds. Say so before it happens, and let the browser draw the message first.
        this.showBusy('Starting your webcam…', 'Setting up face tracking. This takes a few seconds the first time, and the page may pause for a moment. Your camera stays on your device.');
        await nextPaint();
      }
      await this.loadTracker();
      const p = this.settings.perf;
      await this.tracker.start(this.settings.tracking.deviceId, { fps: p.cameraFps, res: p.cameraRes });
      const cam = this.tracker.cameraInfo;
      if (cam && p.cameraFps > 30 && cam.fps && cam.fps < p.cameraFps - 1) {
        this.toast(`Your webcam is running at ${Math.round(cam.fps)} fps. It doesn't offer ${p.cameraFps} fps at this resolution`);
      }
      if (first) this.busyWait = { seq: this.tracker.seq, until: performance.now() + 20000 };
      this.settings.tracking.autoStart = true; this.save();
      this.applyScene();
      const cams = await FaceTracker.cameras();
      const opts = { 'Default camera': '' };
      cams.forEach((c, i) => { opts[c.label || `Camera ${i + 1}`] = c.deviceId; });
      this.camOptions = opts;
      this.deviceCtrl.options(opts);
      return true;
    } catch (e) {
      console.error(e);
      const msg = e.name === 'NotAllowedError' ? 'Webcam permission was denied. Allow camera access in the address bar.' : `Webcam error: ${e.message}`;
      this.status(msg, 'err');
      this.busyWait = null;
      this.hideBusy();
      return false;
    } finally {
      this.camStarting = false;
      this.setCamButton();
    }
  }
  setCamButton() {
    const b = $('btn-cam');
    if (!b) return;
    b.disabled = !!this.camStarting;
    b.textContent = this.camStarting ? 'Starting…' : this.tracker.running ? 'Stop webcam' : 'Start webcam';
    b.classList.toggle('on', this.tracker.running && !this.camStarting);
    document.body.classList.toggle('cam-on', this.tracker.running && !this.camStarting);   // shows the Calibrate button
  }
  showBusy(title, text) {
    $('busy-title').textContent = title;
    $('busy-text').textContent = text;
    $('busy').classList.add('show');
  }
  hideBusy() { $('busy').classList.remove('show'); }
  /** The camera was switched off from outside (Windows, another app): keep trying to get it back. */
  async reconnectCamera() {
    if (this.reconnecting) return;
    this.reconnecting = true;
    this.tracker.stop();
    this.setCamButton();
    this.toast('The webcam was switched off by Windows or another app. Reconnecting…', true);
    while (this.settings.tracking.autoStart && !this.tracker.running) {
      await new Promise((r) => setTimeout(r, 2000));
      if (!this.settings.tracking.autoStart || this.tracker.running) break;   // stopped or restarted by hand
      if (await this.startCamera()) { this.toast('Webcam reconnected'); break; }
    }
    this.reconnecting = false;
  }
  stopCamera() {
    this.tracker.stop();
    this.filter.reset();
    this.armFilter.reset();
    this.settings.tracking.autoStart = false; this.save();
    this.setCamButton();
    this.applyScene();
    this.status('Webcam stopped', 'warn');
  }
  // ---------------------------------------------------------------- microphone
  toggleMic() { if (this.mic.running) this.stopMic(); else this.startMic(); }
  async startMic() {
    try {
      const a = this.settings.audio;
      await this.mic.start(a.deviceId, a.noiseSuppression);
      a.autoStart = true; this.save();
      this.micButton.name('Stop microphone');
      this.applyScene();
      const mics = await Mic.devices();
      const opts = { 'Default microphone': '' };
      mics.forEach((m, i) => { opts[m.label || `Microphone ${i + 1}`] = m.deviceId; });
      this.micOptions = opts;
      this.micDeviceCtrl.options(opts);
      if (this.mic.suspended) this.toast('Click anywhere on the page to switch the mic on');
    } catch (e) {
      console.error(e);
      this.toast(e.name === 'NotAllowedError' ? 'Microphone permission was denied. Allow it in the address bar.' : `Microphone error: ${e.message}`, true);
    }
  }
  stopMic() {
    this.mic.stop();
    this.settings.audio.autoStart = false; this.save();
    this.micButton.name('Start microphone');
    this.applyScene();
  }
  /** Mouth level from the mic, the face tracker, or a combination of the two. */
  /** Auto-blink: a quick blink every 2–6 s, on top of tracked blinks. Returns a copy (pose is the filter's state). */
  autoBlink(pose, now) {
    if (!this.settings.tracking.autoBlink) return pose;
    const next = () => now + 2000 + Math.random() * 4000;
    this._blinkAt ||= next();
    if (now < this._blinkAt) return pose;
    if (now > this._blinkAt + 150) { this._blinkAt = next(); return pose; }
    return { ...pose, blinkL: true, blinkR: true };
  }

  updateMouth(pose, now, dt) {
    const a = this.settings.audio;
    const micOn = this.mic.running && !this.mic.suspended;
    const faceOn = this.src.running && !!this.src.raw;   // a face is actually visible
    const mic = micOn ? this.gate.update(this.mic.levelDb(), a, now, dt) : 0;
    const face = faceOn ? this.faceGate.update(this.src.raw.jaw, a, now, dt) : 0;
    const micT = micOn ? this.gate.talk : 0, faceT = faceOn ? this.faceGate.talk : 0;
    let level = 0, talk = 0;
    if (a.source === 'mic') { level = mic; talk = micT; }
    else if (a.source === 'face') { level = face; talk = faceT; }
    else if (a.source === 'either') { level = Math.max(mic, face); talk = Math.max(micT, faceT); }
    else if (micOn && faceOn) { level = Math.min(mic, face); talk = Math.min(micT, faceT); }   // both must agree
    else { level = micOn ? mic : face; talk = micOn ? micT : faceT; }   // only one available: use it
    pose.mouthLevel = level;
    pose.talk = talk;
    this.drawMouthMeter(level, this.mic.running, this.src.running);
  }
  drawMouthMeter(level, micRunning, faceRunning) {
    const a = this.settings.audio, el = $('mic');
    const showMic = micRunning && a.source !== 'face', showFace = faceRunning && a.source !== 'mic';
    el.style.display = showMic || showFace ? 'block' : 'none';
    if (!showMic && !showFace) return;
    const clamp = (v) => `${Math.max(0, Math.min(100, v))}%`;
    const set = (name, show, value, quiet, loud) => {
      const row = el.querySelector(`[data-m="${name}"]`);
      row.style.display = show ? 'flex' : 'none';
      if (!show) return;
      row.querySelector('.fill').style.width = clamp(value);
      row.querySelector('.tick.quiet').style.left = clamp(quiet);
      row.querySelector('.tick.loud').style.left = clamp(loud);
    };
    const db = (v) => ((v + 80) / 80) * 100;
    set('mic', showMic, db(this.gate.db), db(a.quietDb), db(a.loudDb));
    set('face', showFace, this.faceGate.jaw * 100, a.faceQuiet * 100, a.faceLoud * 100);
    const label = this.mic.suspended && showMic ? 'click page to enable mic' : ['closed', 'talking', 'loud'][level];
    if (label !== this._micLabel) { $('mic-state').textContent = label; this._micLabel = label; }
  }

  /** Load / unload the body tracker to match the arm settings. */
  /**
   * The tracking engine (~4 MB) and models load on the first webcam start, not with the page,
   * so visitors who never start the webcam don't download them.
   */
  loadTracker() {
    this.trackerReady ||= this.tracker.init().then(() => this.applyArms()).catch((e) => {
      this.trackerReady = null;   // let the next Start webcam try again
      console.error(e);
      this.status(`Face tracking failed to load: ${e.message}`, 'err');
      throw e;
    });
    return this.trackerReady;
  }

  async applyArms() {
    const a = this.settings.arms;
    if (!this.tracker.fileset) return;   // not loaded yet: applied when the webcam first starts
    try {
      if (a.enabled) this.status(`Loading arm tracking (${a.quality})…`, 'warn');
      await this.tracker.setPose(a.enabled ? a.quality : null);
      if (!a.enabled) this.armFilter.reset();
      if (a.enabled && !this.tracker.running) this.status('Ready. Press Start webcam at the top.', 'warn');
    } catch (e) {
      console.error(e);
      this.toast(`Arm tracking failed to load: ${e.message}`, true);
    }
  }

  drawPreview(pose) {
    const tr = this.settings.tracking;
    if (!tr.showPreview) return;
    const t = this.tracker;
    const lost = !t.landmarks;
    drawOverlay($('overlay'), t.frame, lost ? t.lastLandmarks : t.landmarks, { style: tr.overlay, lost });
    if (this.settings.arms.enabled && tr.overlay !== 'off') {
      drawBody($('overlay'), t.poseImage, { minVisibility: this.settings.arms.minVisibility, arms: pose.arms, mirror: tr.mirror });
    }
    const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
    const tag = $('preview-tag');
    const text = !lost
      ? `tracking  ·  turn ${deg(pose.headYaw)}  nod ${deg(pose.headPitch)}  tilt ${deg(pose.headRoll)}${pose.blinkL || pose.blinkR ? '  ·  blink' : ''}`
      : pose.lost ? 'face lost: holding pose' : 'no face';
    if (tag.textContent !== text) tag.textContent = text;
    tag.classList.toggle('lost', lost);
  }

  calibrate() {
    const r = this.src.raw;
    if (!r) return this.toast('Start the webcam (or the phone tracker) and face the camera first', true);
    this.settings.tracking.neutral = { yaw: r.yaw, pitch: r.pitch, roll: r.roll, x: r.x, y: r.y,
      gazeX: r.gazeX, gazeY: r.gazeY, browL: r.browL, browR: r.browR, smile: r.smile, blinkL: r.blinkL, blinkR: r.blinkR };   // your resting face, for the designed face
    this.save();
    this.toast('Calibrated: this is now your neutral pose');
  }

  // ---------------------------------------------------------------- settings files
  async exportSettings() {
    const name = 'mask-mk';
    // 'minecraft-vtuber' is the file format's id, shared with the website: keep it so files move both ways.
    const out = { app: 'minecraft-vtuber', version: 2, name, settings: this.settings, skin: this.skin.dataURL };
    // Include an uploaded background if it's a reasonable size.
    if (this.bg.blob && this.bg.blob.size <= 20e6) {
      out.background = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(this.bg.blob); });
    }
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-') || 'avatar'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  importSettings() { $('file-settings').click(); }
  async applyImported(file) {
    try {
      if (file.size > 30e6) throw new Error('that file is too big');
      const json = JSON.parse(await file.text());
      if (!json || typeof json !== 'object') throw new Error('not a settings file');
      const imported = mergeImported(json.settings ?? json);
      // Only embedded images: a file shouldn't make the page fetch things from elsewhere.
      if (json.skin && !DATA_IMAGE.test(json.skin)) throw new Error('the skin in this file is not an embedded PNG');
      if (json.background && !/^data:(image|video)\//.test(json.background)) throw new Error('the background in this file is not embedded');
      const skin = json.skin ? await skinFromDataURL(json.skin) : null;
      const bg = json.background ? await (await fetch(json.background)).blob() : null;
      Object.assign(this.settings, imported);
      if (skin) { this.skin = skin; storeSkin(skin.dataURL); }
      if (bg) {
        await saveBackgroundFile(bg);
        if (this.serverSync) await uploadBackground(bg).catch(() => {});
      }
      this.saveAndReload();
    } catch (e) { this.toast(`Could not import: ${e.message}`, true); }
  }
  resetAll() {
    if (!confirm('Reset all settings to defaults? (Your skin is kept.)')) return;
    this.settings = DEFAULTS();
    this.newInstallDefaults();
    this.saveAndReload();
  }

  saveAndReload() {
    localStorage.setItem('mcvt.settings.v1', JSON.stringify(this.settings));
    sessionStorage.setItem('mcvt.preferLocal', '1');   // this copy is newer than the server's
    location.reload();
  }

  // ---------------------------------------------------------------- input & HUD
  setupInput() {
    $('ui-toggle').addEventListener('click', () => this.toggleUi());
    const tip = $('blink-tip');
    tip.querySelector('.x').addEventListener('click', () => tip.classList.remove('show'));
    tip.querySelector('.open').addEventListener('click', () => { tip.classList.remove('show'); this.studio.toggle(true); });
    // Touch screens (no keys): the Poses button opens a row of pose buttons, which stay usable with the GUI hidden.
    const list = $('pose-list');
    list.innerHTML = POSES.map((p) => `<button type="button" data-pose="${p.id}" aria-pressed="false" title="${p.label}">${p.short}</button>`).join('');
    list.addEventListener('click', (e) => { const id = e.target.closest('[data-pose]')?.dataset.pose; if (id) this.togglePose(id); });
    $('poses-btn').addEventListener('click', () => {
      list.hidden = !list.hidden;
      $('poses-btn').setAttribute('aria-expanded', String(!list.hidden));
      $('poses-btn').classList.toggle('on', !list.hidden);
    });
    $('btn-cam').addEventListener('click', () => this.toggleCamera());
    $('btn-cal').addEventListener('click', () => this.calibrate());
    $('file-skin').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.loadSkinFile(f); e.target.value = ''; });
    $('file-settings').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.applyImported(f); e.target.value = ''; });
    $('file-bg').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) this.setBackgroundFile(f); e.target.value = ''; });
    let depth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; $('drop').classList.add('show'); });
    window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').classList.remove('show'); } });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; $('drop').classList.remove('show');
      const f = e.dataTransfer.files[0];
      if (f) this.loadImageFile(f);
    });
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (e.key === 'h' || e.key === 'H') this.toggleUi();
      if (e.key === 'c' || e.key === 'C') this.calibrate();
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const pose = POSES.find((p) => this.settings.poses.keys[p.id] && this.settings.poses.keys[p.id] === e.key.toLowerCase());
      if (pose) this.togglePose(pose.id);
    });
  }
  /** Preset poses: a key or the panel button turns one on; again (or another pose) turns it off. */
  togglePose(id) {
    this.poses.toggle(id);
    this.updatePoseButtons?.();
    for (const b of $('pose-list').children) {
      const on = b.dataset.pose === this.poses.active;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  /** Hide / show all controls (H, or the Hide GUI button on touch screens). */
  toggleUi() {
    const hidden = document.body.classList.toggle('hide-ui');
    $('ui-toggle').setAttribute('aria-pressed', String(hidden));
    $('ui-toggle').textContent = hidden ? 'Show GUI' : 'Hide GUI';
  }
  status(text, level = 'ok', quiet = false) {
    if (quiet && this._statusText === text) return;
    this._statusText = text;
    $('status-text').textContent = text;
    $('status').className = `hud ${level}`;
  }
  toast(text, error = false) {
    const t = $('toast');
    t.textContent = text;
    t.style.color = error ? '#d4685a' : '';
    t.classList.add('show');
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }
}

const app = new App();
window.__app = app;   // handy in the dev console, and used by the tests
window.app = app;
app.init().catch((e) => {
  console.error(e);
  // No WebGL (graphics driver broken or blocked) is the usual reason the page stops here: say what to do.
  const gl = /WebGL/i.test(e.message);
  app.status(gl ? 'Could not start 3D graphics (WebGL). Update your graphics drivers and restart your computer, then try again.' : `Error: ${e.message}`, 'err');
});
