// Talks to the local server (the mask.mk desktop app): shared state (settings + skin), the
// shared background file, and a WebSocket that streams live tracking from the control page
// to OBS overlays. The hosted site uses relay.js instead.

export async function fetchState() {
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

export async function fetchBackground() {
  try {
    const r = await fetch('/api/background', { cache: 'no-store' });
    return r.ok ? await r.blob() : null;
  } catch { return null; }
}

export async function uploadBackground(blob) {
  const r = await fetch('/api/background', { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
  if (!r.ok) throw new Error(`Server refused the background (${r.status})`);
}

export async function deleteBackground() {
  await fetch('/api/background', { method: 'DELETE' }).catch(() => {});
}

/** Auto-reconnecting WebSocket link. role: 'control' | 'overlay'. */
export class Link {
  constructor(role, onMessage) {
    this.role = role;
    this.onMessage = onMessage;
    this.ws = null;
    this.connected = false;
    this.connect();
  }

  connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => { this.connected = true; ws.send(JSON.stringify({ type: 'hello', role: this.role })); this.onMessage({ type: 'open' }); };
    ws.onmessage = (e) => { try { this.onMessage(JSON.parse(e.data)); } catch (err) { console.warn(err); } };
    ws.onclose = () => {
      this.connected = false;
      if (this.closed) return;
      this.onMessage({ type: 'closed' });
      setTimeout(() => { if (!this.closed) this.connect(); }, 1500);   // server restarted? keep trying
    };
  }

  close() {
    this.closed = true;
    this.ws?.close();
  }

  send(msg) {
    if (this.ws?.readyState === 1) this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }
}

/** Pose -> compact JSON-able object (quaternions as arrays). */
export function packPose(p) {
  const arm = (a) => a && { q: a.q.toArray(), qe: a.qe.toArray(), w: +a.w.toFixed(3), seen: a.seen };
  return {
    type: 'pose',
    headYaw: p.headYaw, headPitch: p.headPitch, headRoll: p.headRoll, lean: p.lean,
    blinkL: p.blinkL, blinkR: p.blinkR, mouthLevel: p.mouthLevel, talk: p.talk,
    arms: p.arms && { left: arm(p.arms.left), right: arm(p.arms.right) },
    expr: p.expr && Object.fromEntries(Object.entries(p.expr).map(([k, v]) => [k, +v.toFixed(2)])),
  };
}
