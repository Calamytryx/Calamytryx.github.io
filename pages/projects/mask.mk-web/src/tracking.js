// Webcam + MediaPipe Face Landmarker -> raw head pose & expression values.
import { FaceLandmarker, PoseLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import * as THREE from 'three';

// Offline app: the models (models/*.task, bundled by `npm run models`) and the engine come
// from the app itself, never from the internet.
const FACE_MODEL = './models/face_landmarker.task';
const POSE_MODEL = (q) => `./models/pose_landmarker_${q}.task`;
const WASM = './vendor/@mediapipe/tasks-vision/wasm';

/**
 * The tracking engine (~10 MB of WebAssembly), downloaded once per page and shared. Without this
 * every tracker (face, body, a CPU fallback, each change of body-tracker quality) fetches it
 * again, and private windows and phones often don't cache a file this big, so each fetch
 * is a full download.
 */
async function shareWasm(fileset) {
  if (typeof fileset?.wasmBinaryPath !== 'string' || fileset.wasmBinaryPath.startsWith('blob:')) return fileset;
  try {
    const res = await fetch(fileset.wasmBinaryPath);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = new Blob([await res.arrayBuffer()], { type: 'application/wasm' });
    return { ...fileset, wasmBinaryPath: URL.createObjectURL(blob) };
  } catch (e) {
    console.warn('Could not preload the tracking engine; each tracker will load it', e);
    return fileset;
  }
}

export class FaceTracker {
  constructor(video) {
    this.video = video;
    this.landmarker = null;
    this.stream = null;
    this.lastVideoTime = -1;
    this.raw = null;          // latest measurement
    this.landmarks = null;    // latest face landmarks (normalised image coords)
    this.lastLandmarks = null;
    this.seq = 0;             // increments for every processed video frame
    this.bodyEvery = 1;       // run the body tracker every Nth frame
    this.faceMs = 0; this.poseMs = 0;   // smoothed cost of each tracker, milliseconds
    this.pose = null;         // body pose landmarker (arms), created on demand
    this.poseQuality = null;
    this.poseImage = null;    // latest pose landmarks, normalised image coords (+ visibility)
    this.poseWorld = null;    // latest pose landmarks, metres, hip-centred
    this.lastSeen = 0;
    this.fps = 0;
    this._frames = 0; this._fpsT = performance.now();
    this._m = new THREE.Matrix4();
    this._e = new THREE.Euler();
    this._q = new THREE.Quaternion();
    this._p = new THREE.Vector3();
    this._s = new THREE.Vector3();
  }

  async init() {
    const fileset = (this.fileset = await shareWasm(await FilesetResolver.forVisionTasks(WASM)));
    const opts = (path, delegate) => ({
      baseOptions: { modelAssetPath: path, delegate },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.4,   // a bit lower than default: keeps tracking at wider angles
      minTrackingConfidence: 0.4,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
    const model = FACE_MODEL;
    try {
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, opts(model, 'GPU'));
    } catch (e) {
      console.warn('GPU delegate failed, using CPU', e);
      this.landmarker = await FaceLandmarker.createFromOptions(fileset, opts(model, 'CPU'));
    }
  }

  /** Turn body/arm tracking on (quality: 'lite' | 'full') or off (null). */
  async setPose(quality) {
    if (quality === this.poseQuality) return;
    this.pose?.close();
    this.pose = null;
    this.poseQuality = quality;
    this.poseImage = this.poseWorld = null;
    if (!quality) return;
    const model = POSE_MODEL(quality);
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: model, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    let pose;
    try { pose = await PoseLandmarker.createFromOptions(this.fileset, opts('GPU')); }
    catch (e) { console.warn('Pose GPU delegate failed, using CPU', e); pose = await PoseLandmarker.createFromOptions(this.fileset, opts('CPU')); }
    if (this.poseQuality === quality) this.pose = pose; else pose.close();   // switched again while loading
  }

  /** opts: { fps: 30 | 60, res: '480p' | '720p' } */
  async start(deviceId, opts = {}) {
    this.stop();
    const [w, h] = opts.res === '720p' ? [1280, 720] : [640, 480];
    this.stream = await navigator.mediaDevices.getUserMedia({
      // No camera chosen: ask for the front one (some phones default to the back). A preference, so webcams without one still work.
      video: { deviceId: deviceId ? { exact: deviceId } : undefined, facingMode: deviceId ? undefined : 'user', width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: opts.fps || 30 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    // Windows (or another app) can switch the camera off under us, e.g. when a fullscreen
    // game takes over. Report it so the app can reconnect. (Our own stop() doesn't fire this.)
    const stream = this.stream;
    stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (this.stream === stream) this.onEnded?.(); });
    // Browsers may pause a video nobody can see; the tracker still needs its frames.
    this.video.onpause = () => { if (this.stream === stream) this.video.play().catch(() => {}); };
    // A live video's currentTime keeps advancing between frames, so it can't tell us
    // when a *new* webcam frame arrived. requestVideoFrameCallback can.
    this.newFrame = false;
    if ('requestVideoFrameCallback' in this.video) {
      const onFrame = () => {
        if (this.stream !== stream) return;           // camera restarted/stopped
        this.newFrame = true;
        this.video.requestVideoFrameCallback(onFrame);
      };
      this.video.requestVideoFrameCallback(onFrame);
    }
    this._frames = 0; this._fpsT = performance.now();
    // Reads frames straight from the camera track. Used while the window is minimised or covered:
    // the browser stops rendering the <video> then, its clock freezes and it would deliver no new frames.
    this.capture = typeof ImageCapture === 'function' ? new ImageCapture(stream.getVideoTracks()[0]) : null;
    this._grabbing = false; this._bm = null;
  }

  stop() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null; this.capture = null;
    this._bm?.close?.(); this._bm = null;
    this.video.srcObject = null;
    this.raw = null;
    this.landmarks = this.lastLandmarks = null;
    this.poseImage = this.poseWorld = null;
  }

  get running() { return !!this.stream; }

  /** What the webcam actually delivers (it may ignore what we asked for). */
  get cameraInfo() {
    const s = this.stream?.getVideoTracks()[0]?.getSettings();
    return s ? { fps: s.frameRate, width: s.width, height: s.height } : null;
  }

  static async cameras() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput');
  }

  /** The current webcam frame, drawn at its real size into this.frame (a canvas). */
  copyFrame(v, w = v.videoWidth, h = v.videoHeight) {
    const c = (this.frame ||= document.createElement('canvas'));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.frameCtx = null; }
    (this.frameCtx ||= c.getContext('2d', { alpha: false })).drawImage(v, 0, 0, w, h);
    return c;
  }

  /** Call every frame. Returns true when a new measurement arrived. hidden: video frame callbacks are paused (window hidden or minimised). */
  poll(hidden = document.hidden) {
    const v = this.video;
    if (!this.landmarker || !this.stream) return false;
    let frame;
    if (hidden && this.capture) {
      // Minimised/covered window: the <video> element stops rendering (its clock freezes), so pull the newest
      // camera frame straight from the track (async) and use it on the next tick.
      if (!this._grabbing) {
        this._grabbing = true;
        this.capture.grabFrame()
          .then((bm) => { this._bm?.close?.(); this._bm = bm; })
          .catch(() => { this.capture = null; })      // not supported: fall back to the <video> path
          .finally(() => { this._grabbing = false; });
      }
      const bm = this._bm;
      if (!bm) return false;
      this._bm = null;
      frame = this.copyFrame(bm, bm.width, bm.height);
      bm.close();
    } else {
      if (v.readyState < 2) return false;
      if ('requestVideoFrameCallback' in v && !hidden) {
        if (!this.newFrame) return false;              // no new webcam frame since last time
        this.newFrame = false;
      } else {
        if (v.currentTime === this.lastVideoTime) return false;
        this.lastVideoTime = v.currentTime;
      }
      // Track a copy of the frame on a canvas, and show that same canvas as the preview, so the
      // outline always lines up with what was tracked.
      frame = this.copyFrame(v);
    }
    const ts = performance.now();
    // Track a copy of the frame on a canvas, and show that same canvas as the preview, so the
    // outline always lines up with what was tracked (phones can lay out or rotate the <video>
    // element differently from the frames it delivers).
    const res = this.landmarker.detectForVideo(frame, ts);
    const tFace = performance.now();
    this._poseTick = (this._poseTick || 0) + 1;
    if (this.pose && this._poseTick >= this.bodyEvery) {
      this._poseTick = 0;
      const pr = this.pose.detectForVideo(frame, ts);
      this.poseImage = pr.landmarks?.[0] ?? null;
      this.poseWorld = pr.worldLandmarks?.[0] ?? null;
      this.poseMs += (performance.now() - tFace - this.poseMs) * 0.1;
    }
    this.faceMs += (tFace - ts - this.faceMs) * 0.1;
    this._frames++;
    const now = performance.now();
    if (now - this._fpsT > 1000) { this.fps = (this._frames * 1000) / (now - this._fpsT); this._frames = 0; this._fpsT = now; }

    this.seq++;
    this.landmarks = res.faceLandmarks?.[0] ?? null;
    if (this.landmarks) this.lastLandmarks = this.landmarks;
    if (!res.facialTransformationMatrixes?.length) { this.raw = null; return true; }
    this._m.fromArray(res.facialTransformationMatrixes[0].data);
    this._m.decompose(this._p, this._q, this._s);
    this._e.setFromQuaternion(this._q, 'YXZ');
    const bs = {};
    for (const c of res.faceBlendshapes?.[0]?.categories ?? []) bs[c.categoryName] = c.score;
    const b = (name) => bs[name] ?? 0;
    this.raw = {
      yaw: this._e.y, pitch: this._e.x, roll: this._e.z,
      x: this._p.x, y: this._p.y, z: this._p.z,            // centimetres-ish, camera space
      blinkL: bs.eyeBlinkLeft ?? 0, blinkR: bs.eyeBlinkRight ?? 0,  // subject's own left/right
      jaw: bs.jawOpen ?? 0,
      // For the designed face (facerig.js). + = towards the subject's own left / up / raised / smiling.
      gazeX: (b('eyeLookOutLeft') + b('eyeLookInRight') - b('eyeLookInLeft') - b('eyeLookOutRight')) / 2,
      gazeY: (b('eyeLookUpLeft') + b('eyeLookUpRight') - b('eyeLookDownLeft') - b('eyeLookDownRight')) / 2,
      browL: (b('browInnerUp') + b('browOuterUpLeft')) / 2 - b('browDownLeft'),
      browR: (b('browInnerUp') + b('browOuterUpRight')) / 2 - b('browDownRight'),
      smile: (b('mouthSmileLeft') + b('mouthSmileRight') - b('mouthFrownLeft') - b('mouthFrownRight')) / 2,
    };
    this.lastSeen = now;
    return true;
  }
}

// Designed-face values (pose.expr), in avatar space: gx + = towards the viewer's right, gy + = up,
// brows + = raised, smile + = smiling (- = frowning), lids 0 = open .. 1 = shut. L / R = the avatar's own eyes.
const NO_EXPR = { gx: 0, gy: 0, browL: 0, browR: 0, smile: 0, lidL: 0, lidR: 0 };

/** Turns raw tracker output into a smoothed avatar pose. */
export class PoseFilter {
  constructor() {
    this.pose = { headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, blinkL: false, blinkR: false, mouthLevel: 0, talk: 0, t: 0, lost: false, expr: { ...NO_EXPR } };
    this.reset();
  }

  /** Forget the held pose (e.g. when the webcam is switched off). */
  reset() {
    this.held = null;       // last good target pose, kept while the face is lost
    this.lostSince = 0;
    this.lastRaw = null; this.lastRawT = 0; this.suspect = 0; this.rejected = false; this.lastSeq = -1;
  }

  update(raw, settings, dt, now, seq = 0) {
    const tr = settings.tracking;
    const p = this.pose;
    p.t += dt;

    // At extreme angles MediaPipe sometimes returns one or two wildly wrong poses
    // just before losing the face. Ignore sudden jumps unless they persist.
    if (raw && seq !== this.lastSeq) {
      this.lastSeq = seq;
      const prev = this.lastRaw;
      const jump = prev && now - this.lastRawT < 400 &&
        Math.max(Math.abs(raw.yaw - prev.yaw), Math.abs(raw.pitch - prev.pitch), Math.abs(raw.roll - prev.roll)) > 0.6;
      if (jump && this.suspect < 3) { this.suspect++; this.rejected = true; }
      else { this.suspect = 0; this.rejected = false; this.lastRaw = raw; this.lastRawT = now; }
    }
    const good = raw && !this.rejected ? raw : null;

    let target, returning = false, exprTarget = NO_EXPR;
    if (good) {
      const n = tr.neutral, k = tr.headSensitivity, m = tr.mirror ? -1 : 1;
      const clamp = (v, a) => Math.max(-a, Math.min(a, v));
      target = {
        headYaw: clamp((good.yaw - n.yaw) * k * m, 1.3),
        headPitch: clamp((good.pitch - n.pitch) * k * (tr.pitchInvert ? -1 : 1), 0.9),
        headRoll: clamp((good.roll - n.roll) * k * m, 0.8),
        lean: clamp(-(good.x - n.x) * 0.012 * tr.lean * m, 0.35),
      };
      this.held = target;
      this.lostSince = 0;
      p.lost = false;
      // Blinks: snap, no smoothing. Mirror swaps which avatar eye responds.
      const th = tr.blinkThreshold;
      let L = good.blinkL > th, R = good.blinkR > th;
      if (!tr.winks) L = R = (good.blinkL + good.blinkR) / 2 > th;
      if (tr.mirror) [L, R] = [R, L];
      p.blinkL = L && tr.detectBlinks; p.blinkR = R && tr.detectBlinks;
      // Designed face: relative to the calibrated face, scaled so a clear expression reaches about 1.
      const c = (v) => clamp(v, 1);
      // Eyelids: open at rest (calibrated, else just under the threshold), shut at the blink threshold.
      const lid = (v, rest) => {
        const open = Math.min(th - 0.05, Math.max(th - 0.25, rest == null ? th - 0.15 : rest + 0.05));
        return tr.detectBlinks ? Math.max(0, Math.min(1, (v - open) / (th - open))) : 0;
      };
      let lidL = lid(good.blinkL, n.blinkL), lidR = lid(good.blinkR, n.blinkR);
      if (!tr.winks) lidL = lidR = (lidL + lidR) / 2;
      let browL = c((good.browL - (n.browL || 0)) * 2.5), browR = c((good.browR - (n.browR || 0)) * 2.5);
      if (tr.mirror) { [lidL, lidR] = [lidR, lidL]; [browL, browR] = [browR, browL]; }
      exprTarget = {
        gx: c((good.gazeX - (n.gazeX || 0)) * 2 * m), gy: c((good.gazeY - (n.gazeY || 0)) * 2),
        smile: c((good.smile - (n.smile || 0)) * 2), browL, browR, lidL, lidR,
      };
    } else {
      // Face lost: stay where we were (optionally drift back to centre after a while).
      if (!this.lostSince) this.lostSince = now;
      p.lost = !!this.held;
      p.blinkL = p.blinkR = false;
      const ret = tr.returnAfter;
      if (this.held && (ret <= 0 || now - this.lostSince < ret * 1000)) target = this.held;
      else { target = { headYaw: 0, headPitch: 0, headRoll: 0, lean: 0 }; returning = !!this.held; }
    }

    // Frame-rate independent exponential smoothing, plus a turn-speed limit
    // so the head can never snap across in a single frame.
    const sm = Math.min(0.97, tr.smoothing);
    let a = 1 - Math.pow(sm, dt * 60 * 0.5 + 0.0001);
    if (returning) a *= 0.2;
    const maxStep = tr.maxSpeed * dt;
    for (const key of ['headYaw', 'headPitch', 'headRoll', 'lean']) {
      const step = (target[key] - p[key]) * a;
      const lim = key === 'lean' ? maxStep * 0.5 : maxStep;
      p[key] += Math.max(-lim, Math.min(lim, step));
    }
    const ke = 1 - Math.exp(-dt / 0.04);   // light smoothing: expressions should feel instant
    for (const key in NO_EXPR) p.expr[key] += (exprTarget[key] - p.expr[key]) * ke;
    return p;
  }
}
