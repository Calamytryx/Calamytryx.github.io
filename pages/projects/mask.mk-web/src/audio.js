// Microphone volume -> mouth state (closed / talking / loud).

export class Mic {
  constructor() { this.stream = null; this.ctx = null; this.analyser = null; this.buf = null; }

  get running() { return !!this.stream; }

  async start(deviceId, noiseSuppression = true) {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression,
        autoGainControl: false,   // keeps the thresholds meaningful
      },
      video: false,
    });
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    src.connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    // Browsers keep audio suspended until the user interacts with the page.
    if (this.ctx.state === 'suspended') {
      const resume = () => this.ctx?.resume();
      window.addEventListener('pointerdown', resume, { once: true });
      window.addEventListener('keydown', resume, { once: true });
    }
  }

  stop() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.ctx?.close();
    this.stream = this.ctx = this.analyser = null;
  }

  get suspended() { return this.ctx?.state === 'suspended'; }

  /** Current loudness in dBFS (−100 … 0). */
  levelDb() {
    if (!this.analyser) return -100;
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    return Math.max(-100, 20 * Math.log10(Math.sqrt(sum / this.buf.length) || 1e-10));
  }

  static async devices() {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  }
}

/** Opens instantly, but only closes (or drops a level) after holdMs, so it doesn't flicker. */
function applyHold(gate, target, holdMs, now) {
  if (target >= gate.level || now >= gate.holdUntil) {
    gate.level = target;
    if (target > 0) gate.holdUntil = now + holdMs;
  }
  return gate.level;
}

/** Microphone dB level -> mouth level 0 (closed) / 1 (talking) / 2 (loud). */
export class MouthGate {
  constructor() { this.level = 0; this.holdUntil = 0; this.talk = 0; this.db = -100; }

  update(rawDb, a, now, dt) {
    const db = rawDb + a.gain;
    // Fast attack, slower release on the displayed level.
    this.db = db > this.db ? db : this.db + (db - this.db) * Math.min(1, dt * 12);
    applyHold(this, db >= a.loudDb ? 2 : db >= a.quietDb ? 1 : 0, a.holdMs, now);
    // 0..1 "how much are you talking" for head bob.
    const t = Math.max(0, Math.min(1, (this.db - a.quietDb) / Math.max(6, a.loudDb - a.quietDb + 10)));
    this.talk += (t - this.talk) * Math.min(1, dt * 15);
    return this.level;
  }
}

/** Face-tracked mouth openness (MediaPipe jawOpen, 0..1) -> mouth level. */
export class FaceMouthGate {
  constructor() { this.level = 0; this.holdUntil = 0; this.talk = 0; this.jaw = 0; }

  update(jaw, a, now, dt) {
    this.jaw += (jaw - this.jaw) * Math.min(1, dt * 25);
    applyHold(this, this.jaw >= a.faceLoud ? 2 : this.jaw >= a.faceQuiet ? 1 : 0, a.holdMs, now);
    const t = Math.max(0, Math.min(1, (this.jaw - a.faceQuiet) / Math.max(0.05, a.faceLoud - a.faceQuiet)));
    this.talk += (t - this.talk) * Math.min(1, dt * 15);
    return this.level;
  }
}
