// Live link from the control page to OBS overlays on the hosted site.
//
// Both pages join a Supabase Realtime channel named after the browser's secret overlay key.
// The channel is only used to find each other and to set up a direct WebRTC connection
// (both pages run on the same computer). Poses then stream over that connection at full
// frame rate and don't count against Supabase's message limits. If no direct connection
// can be made, messages go through the channel instead, at a lower rate.
//
// Same interface as the local-server Link in sync.js: send(msg), connected, close(),
// and onMessage({ type: 'open' | 'closed' | 'overlays' | 'state' | 'pose' | 'camera', ... }).

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
// ms between relayed messages of each type. Each one counts against Supabase's monthly and per-second message caps.
const RELAY_GAP = { pose: 250, camera: 300, state: 500 };
const POSE_KEEPALIVE = 3000;   // ms: relay a pose this often even if it hasn't changed
const MAX_RELAY = 200000;      // characters. Supabase's free plan caps a broadcast at 256 KB
const CHUNK = 16000;           // data channel message size for big state messages
const MAX_ATTEMPTS = 3;        // direct connection attempts per overlay before relaying only

/** Wait until ICE gathering is done (or a short timeout), so one offer/answer carries every candidate. */
function gathered(pc, ms = 2500) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
    });
  });
}

function sendBig(ch, data) {
  if (data.length <= CHUNK) return ch.send(data);
  const id = Math.random().toString(36).slice(2), n = Math.ceil(data.length / CHUNK);
  for (let i = 0; i < n; i++) ch.send(JSON.stringify({ type: 'chunk', id, i, n, d: data.slice(i * CHUNK, (i + 1) * CHUNK) }));
}

/** Whether a packed pose (sync.js packPose) differs enough from the last relayed one to be worth a message. */
export function poseMoved(a, b) {
  if (!a || !b) return true;
  for (const k of ['blinkL', 'blinkR', 'mouthLevel']) if (a[k] !== b[k]) return true;
  for (const k of ['headYaw', 'headPitch', 'headRoll', 'lean']) if (Math.abs((a[k] || 0) - (b[k] || 0)) > 0.02) return true;
  if (Math.abs((a.talk || 0) - (b.talk || 0)) > 0.1) return true;
  for (const k in { ...a.expr, ...b.expr }) if (Math.abs((a.expr?.[k] || 0) - (b.expr?.[k] || 0)) > 0.05) return true;
  for (const side of ['left', 'right']) {
    const x = a.arms?.[side], y = b.arms?.[side];
    if (!x !== !y) return true;
    if (!x) continue;
    if (x.seen !== y.seen || Math.abs(x.w - y.w) > 0.05) return true;
    for (const q of ['q', 'qe']) if (x[q].some((v, i) => Math.abs(v - y[q][i]) > 0.01)) return true;
  }
  return false;
}

export class CloudLink {
  /** client: Supabase client. key: the user's overlay key. role: 'control' | 'overlay'. */
  constructor(client, key, role, onMessage) {
    this.client = client;
    this.role = role;
    this.onMessage = onMessage;
    this.id = crypto.randomUUID();
    this.connected = false;
    this.closed = false;
    this.peers = new Map();        // control: overlay id -> peer. overlay: control id -> peer
    this.overlays = new Set();     // control: overlay ids present in the channel
    this.attempts = new Map();
    this.lastState = null;
    this.relayAt = {}; this.relayTimer = {}; this.relayMsg = {};
    this.chunks = null;

    this.channel = client.channel(`vt-${key}`, { config: { broadcast: { self: false }, presence: { key: this.id } } });
    this.channel
      .on('broadcast', { event: 'm' }, ({ payload }) => this.onSignal(payload))
      .on('presence', { event: 'sync' }, () => this.onPresence())
      .subscribe((status) => {
        if (this.closed) return;
        if (status === 'SUBSCRIBED') {
          this.connected = true;
          this.channel.track({ role }).catch(() => {});
          this.emit({ type: 'open' });
        } else {   // CLOSED, CHANNEL_ERROR, TIMED_OUT: the SDK keeps trying to rejoin
          this.connected = false;
          this.emit({ type: 'closed' });
        }
      });
  }

  /** Overlays with a working direct connection. */
  get direct() {
    let n = 0;
    for (const [id, p] of this.peers) if (this.overlays.has(id) && p.live?.readyState === 'open') n++;
    return n;
  }

  emit(m) { if (!this.closed) this.onMessage(m); }

  signal(payload) {
    if (!this.connected) return;
    this.channel.send({ type: 'broadcast', event: 'm', payload: { ...payload, from: this.id } }).catch(() => {});
  }

  // ------------------------------------------------------------ control page side
  /** Send state / pose / camera to every overlay: directly where possible, otherwise relayed. */
  send(msg) {
    if (this.role !== 'control' || this.closed) return;
    if (msg.type === 'state') this.lastState = msg;
    if (!this.overlays.size) return;
    const data = JSON.stringify(msg);
    let missing = this.overlays.size;
    for (const [id, p] of this.peers) {
      if (!this.overlays.has(id)) continue;
      const ch = msg.type === 'state' ? p.state : p.live;
      if (ch?.readyState !== 'open') continue;
      try {
        if (msg.type === 'state') sendBig(ch, data);
        else if (ch.bufferedAmount < 1 << 18) ch.send(data);   // drop a frame rather than queue up lag
        missing--;
      } catch (e) { console.warn('Direct send failed', e); }
    }
    if (missing > 0) this.relay(msg.type, msg);
  }

  onPresence() {
    const state = this.channel.presenceState();
    const overlays = new Set(Object.keys(state).filter((k) => state[k].some((m) => m.role === 'overlay')));
    if (this.role !== 'control') return this.emit({ type: 'controls', count: Object.values(state).filter((ms) => ms.some((m) => m.role === 'control')).length });
    const added = [...overlays].filter((id) => !this.overlays.has(id));
    this.overlays = overlays;
    for (const id of [...this.peers.keys()]) if (!overlays.has(id)) this.dropPeer(id);
    for (const id of added) { this.attempts.set(id, 0); this.connectPeer(id); }
    if (added.length) this.relayedPose = null;   // a new overlay needs the current pose now
    if (added.length && this.lastState) this.relay('state', this.lastState, true);   // shows up before the direct link is ready
    this.emit({ type: 'overlays', count: overlays.size });
  }

  async connectPeer(remote) {
    const tries = (this.attempts.get(remote) || 0) + 1;
    if (tries > MAX_ATTEMPTS) return;   // keep relaying
    this.attempts.set(remote, tries);
    this.dropPeer(remote);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = {
      pc,
      live: pc.createDataChannel('live', { ordered: false, maxRetransmits: 0 }),
      state: pc.createDataChannel('state'),
    };
    this.peers.set(remote, peer);
    peer.state.onopen = () => {
      if (this.lastState) { try { sendBig(peer.state, JSON.stringify(this.lastState)); } catch (e) { console.warn(e); } }
    };
    peer.live.onopen = () => this.emit({ type: 'overlays', count: this.overlays.size });   // refresh "direct" in the status
    pc.onconnectionstatechange = () => {
      if (pc.connectionState !== 'failed' || this.peers.get(remote) !== peer) return;
      this.dropPeer(remote);
      this.emit({ type: 'overlays', count: this.overlays.size });
      setTimeout(() => { if (!this.closed && this.overlays.has(remote) && !this.peers.has(remote)) this.connectPeer(remote); }, 4000);
    };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await gathered(pc);
      if (this.peers.get(remote) === peer) this.signal({ t: 'offer', to: remote, sdp: pc.localDescription.sdp });
    } catch (e) { console.warn('Could not start a direct connection to OBS', e); }
  }

  // ------------------------------------------------------------ overlay side
  async acceptOffer(from, sdp) {
    for (const id of [...this.peers.keys()]) this.dropPeer(id);   // one control page at a time: the newest wins
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { pc, live: null, state: null };
    this.peers.set(from, peer);
    pc.ondatachannel = ({ channel }) => {
      if (channel.label !== 'live' && channel.label !== 'state') return;
      peer[channel.label] = channel;
      channel.onmessage = (e) => this.onDirect(e.data);
    };
    pc.onconnectionstatechange = () => {
      if ((pc.connectionState === 'failed' || pc.connectionState === 'closed') && this.peers.get(from) === peer) this.dropPeer(from);
    };
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (this.peers.get(from) === peer) this.signal({ t: 'answer', to: from, sdp: pc.localDescription.sdp });
    } catch (e) { console.warn('Could not accept the direct connection', e); }
  }

  onDirect(data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m?.type === 'chunk') {
      if (!this.chunks || this.chunks.id !== m.id) this.chunks = { id: m.id, parts: [], got: 0 };
      const c = this.chunks;
      if (c.parts[m.i] === undefined) { c.parts[m.i] = m.d; c.got++; }
      if (c.got < m.n) return;
      this.chunks = null;
      try { m = JSON.parse(c.parts.join('')); } catch { return; }
    }
    if (m && typeof m.type === 'string') this.emit(m);
  }

  // ------------------------------------------------------------ both
  onSignal(m) {
    if (this.closed || !m || typeof m !== 'object' || typeof m.from !== 'string') return;
    if (m.to && m.to !== this.id) return;
    if (this.role === 'control') {
      if (m.t !== 'answer' || typeof m.sdp !== 'string') return;
      const p = this.peers.get(m.from);
      if (p?.pc.signalingState === 'have-local-offer') p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).catch((e) => console.warn(e));
      return;
    }
    if (m.t === 'offer' && typeof m.sdp === 'string') return this.acceptOffer(m.from, m.sdp);
    if (m.t === 'msg' && m.msg && typeof m.msg.type === 'string') {
      const direct = [...this.peers.values()].some((p) => p.live?.readyState === 'open');
      if (direct && m.msg.type !== 'state') return;   // already arriving directly
      this.emit({ ...m.msg, relayed: true });
    }
  }

  /** Through the Realtime channel, at most one message per RELAY_GAP per type (the newest wins). */
  relay(type, msg, now = false) {
    if (!this.connected) return;
    this.relayMsg[type] = msg;
    const wait = (RELAY_GAP[type] ?? 250) - (performance.now() - (this.relayAt[type] || 0));
    if (now || wait <= 0) return this.flushRelay(type);
    this.relayTimer[type] ||= setTimeout(() => this.flushRelay(type), wait);
  }

  flushRelay(type) {
    clearTimeout(this.relayTimer[type]);
    this.relayTimer[type] = null;
    const msg = this.relayMsg[type];
    this.relayMsg[type] = null;
    if (!msg || this.closed) return;
    // A still avatar (webcam off, tab left open) costs a message every few seconds instead of every frame.
    if (type === 'pose' && !poseMoved(msg, this.relayedPose) && performance.now() - this.relayAt.pose < POSE_KEEPALIVE) return;
    if (type === 'pose') this.relayedPose = msg;
    this.relayAt[type] = performance.now();
    const payload = { t: 'msg', msg };
    if (JSON.stringify(payload).length > MAX_RELAY) return console.warn(`${type} is too big to relay; OBS gets it once the direct connection is up`);
    this.signal(payload);
  }

  dropPeer(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    try { p.pc.close(); } catch { /* already closed */ }
  }

  close() {
    this.closed = true;
    for (const id of [...this.peers.keys()]) this.dropPeer(id);
    for (const t of Object.values(this.relayTimer)) clearTimeout(t);
    this.connected = false;
    // Removing the last channel leaves the socket open, and an open socket counts as a Realtime connection.
    const client = this.client;
    client.removeChannel(this.channel).then(() => { if (!client.getChannels().length) client.realtime.disconnect(); }, () => {});
  }
}
