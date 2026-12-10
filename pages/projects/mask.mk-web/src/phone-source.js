// A phone streaming its own tracking results (see phone.js). Looks like the webcam tracker to the
// rest of the app: running / raw / poseImage / poseWorld / seq / fps / poll().
const LIVE_MS = 2000;   // no packet for this long = the phone has stopped

const unpack = (a) => {
  if (!Array.isArray(a) || a.length < 4) return null;
  const out = [];
  for (let i = 0; i + 3 < a.length; i += 4) out.push({ x: a[i], y: a[i + 1], z: a[i + 2], visibility: a[i + 3] });
  return out;
};

export class PhoneSource {
  constructor() {
    this.raw = null; this.poseImage = null; this.poseWorld = null;
    this.seq = 0; this.fps = 0; this.last = 0; this.fresh = false;
    this._n = 0; this._t = performance.now();
  }

  get live() { return this.last > 0 && performance.now() - this.last < LIVE_MS; }
  get running() { return this.live; }

  push(m) {
    const o = m.raw && typeof m.raw === 'object' ? m.raw : null;
    this.raw = o && Number.isFinite(o.yaw) ? o : null;
    this.poseImage = unpack(m.img);
    this.poseWorld = unpack(m.world);
    this.seq++;
    this.last = performance.now();
    this.fresh = true;
    this._n++;
    const dt = this.last - this._t;
    if (dt > 1000) { this.fps = (this._n * 1000) / dt; this._n = 0; this._t = this.last; }
  }

  /** True once per new packet. */
  poll() { const f = this.fresh; this.fresh = false; return f; }
}
