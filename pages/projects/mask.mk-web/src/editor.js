// Pixel editor for the expression faces (Normal / Eyes closed / Talking / Wide).
import { FACE_STATES, HEAD_SIDES, emptyPatch, composeState, visibleFace, facePalette, autoPatches, patchSize, editPatch, resizePatch } from './faces.js';

const CELL = 34;
const SIDE_LABELS = { front: 'Front', back: 'Back', left: 'Left', right: 'Right', top: 'Top', bottom: 'Bottom' };
const STATE_FOR_TAB = {
  neutral: { eyeR: false, eyeL: false, mouth: 0 },
  blink: { eyeR: true, eyeL: true, mouth: 0 },
  mouthQuiet: { eyeR: false, eyeL: false, mouth: 1 },
  mouthLoud: { eyeR: false, eyeL: false, mouth: 2 },
};

export class FaceEditor {
  constructor(app) {
    this.app = app;
    this.tab = 'blink';
    this.tool = 'pencil';
    this.color = '#3a1418';
    this.preview = true;
    this.open = false;
    this.hover = -1;
    this.recent = [];
    this.wholeHead = false;   // edit every side of the head, not just the face
    this.side = 'front';
    this.el = document.createElement('div');
    this.el.id = 'face-editor';
    this.el.className = 'hud';
    this.el.innerHTML = `
      <div class="fe-head"><b>Face editor</b><span class="fe-sub">paint each expression</span><button class="fe-x" title="Close">x</button></div>
      <div class="fe-tabs">${FACE_STATES.map((s) => `<button data-tab="${s.id}">${s.label}</button>`).join('')}</div>
      <p class="fe-help"></p>
      <div class="fe-row"><label><input type="checkbox" class="fe-whole"> Edit the whole head</label></div>
      <div class="fe-sides" hidden>${Object.keys(HEAD_SIDES).map((k) => `<button data-side="${k}">${SIDE_LABELS[k]}</button>`).join('')}</div>
      <div class="fe-canvas-wrap"><canvas width="${CELL * 8}" height="${CELL * 8}"></canvas></div>
      <div class="fe-tools">
        <button data-tool="pencil" title="Paint (left click)">Paint</button>
        <button data-tool="erase" title="Back to skin (right click)">Use skin</button>
        <button data-tool="pick" title="Pick a colour (Alt + click)">Pick</button>
        <input type="color" class="fe-color" title="Paint colour">
      </div>
      <div class="fe-swatches"></div>
      <div class="fe-row">
        <label>Paints on <select class="fe-layer">
          <option value="auto">Whichever layer shows</option>
          <option value="inner">Inner layer (face)</option>
          <option value="outer">Outer layer (hat, glasses)</option>
        </select></label>
      </div>
      <div class="fe-row">
        <select class="fe-copy"><option value="">Copy from…</option></select>
        <button class="fe-clear">Clear this face</button>
      </div>
      <div class="fe-row">
        <label><input type="checkbox" class="fe-preview" checked> Show on model while editing</label>
      </div>
      <p class="fe-hint">Squares with a corner mark are painted for this face. Everything else comes from your skin.<br>Sunglasses or a mask on the outer layer? Set Eyes closed to paint on the inner layer.<br>Left click paints, right click goes back to the skin, Alt + click picks a colour.</p>`;
    document.body.appendChild(this.el);
    this.canvas = this.el.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.bind();
  }

  get patches() { return this.app.settings.face.patches; }
  get layers() { return (this.app.settings.face.layers ||= {}); }
  get layer() { return this.layers[this.tab] || 'auto'; }
  /** Cells per side of the grid: one per skin texel (16 on an HD 128×128 skin). */
  get n() { return patchSize(this.app.skin); }
  /** The patch being edited: this face's front (the face) or another side of the head. With create, made or resized to the grid. */
  patch(create = false) {
    if (this.side === 'front') return create ? editPatch(this.patches, this.tab, this.n) : this.patches[this.tab];
    const sides = (this.app.settings.face.sides ||= {});
    if (!create) return sides[this.tab]?.[this.side];
    return editPatch((sides[this.tab] ||= {}), this.side, this.n);
  }

  bind() {
    const q = (s) => this.el.querySelector(s);
    q('.fe-x').onclick = () => this.toggle(false);
    this.el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { this.tab = b.dataset.tab; this.refresh(); }));
    this.el.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => { this.tool = b.dataset.tool; this.refresh(); }));
    q('.fe-color').oninput = (e) => { this.color = e.target.value; this.tool = 'pencil'; this.refreshTools(); };
    q('.fe-preview').onchange = (e) => { this.preview = e.target.checked; };
    q('.fe-whole').onchange = (e) => {
      this.wholeHead = e.target.checked;
      if (!this.wholeHead) this.side = 'front';
      this.refresh();
    };
    this.el.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { this.side = b.dataset.side; this.refresh(); }));
    q('.fe-layer').onchange = (e) => { this.layers[this.tab] = e.target.value; this.changed(); };
    q('.fe-clear').onclick = () => { this.patch(true).fill(null); this.changed(); };
    q('.fe-copy').onchange = (e) => {
      const from = e.target.value;
      e.target.value = '';
      if (from) {
        this.patches[this.tab] = [...(this.patches[from] || emptyPatch())];
        this.layers[this.tab] = this.layers[from] || 'auto';
        const sides = (this.app.settings.face.sides ||= {});
        sides[this.tab] = Object.fromEntries(Object.entries(sides[from] || {}).map(([k, p]) => [k, [...p]]));
        this.el.querySelector('.fe-layer').value = this.layer;
        this.changed();
      }
    };

    const cellAt = (e) => {
      const r = this.canvas.getBoundingClientRect();
      const n = this.n, c = Math.floor(((e.clientX - r.left) / r.width) * n), row = Math.floor(((e.clientY - r.top) / r.height) * n);
      return c >= 0 && c < n && row >= 0 && row < n ? row * n + c : -1;
    };
    let mode = null;
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('pointerdown', (e) => {
      const i = cellAt(e);
      if (i < 0) return;
      if (e.altKey || this.tool === 'pick') { this.pick(i); return; }
      mode = e.button === 2 || this.tool === 'erase' ? 'erase' : 'paint';
      this.canvas.setPointerCapture(e.pointerId);
      this.apply(i, mode);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const i = cellAt(e);
      if (i !== this.hover) { this.hover = i; this.draw(); }
      if (mode && i >= 0) this.apply(i, mode);
    });
    this.canvas.addEventListener('pointerup', () => {
      if (mode && this.color && !this.recent.includes(this.color)) { this.recent.unshift(this.color); this.recent.length = Math.min(6, this.recent.length); this.refreshSwatches(); }
      mode = null;
    });
    this.canvas.addEventListener('pointerleave', () => { this.hover = -1; this.draw(); });
  }

  apply(i, mode) {
    const p = this.patch(true);
    const v = mode === 'erase' ? null : this.color;
    if (p[i] === v) return;
    p[i] = v;
    this.changed();
  }

  pick(i) {
    const img = this.faceImage;
    const n = this.n, t = img.width / n;   // texels per cell
    const k = (Math.floor(Math.floor(i / n) * t) * img.width + Math.floor((i % n) * t)) * 4;
    this.color = '#' + [0, 1, 2].map((o) => img.data[k + o].toString(16).padStart(2, '0')).join('');
    this.tool = 'pencil';
    this.refreshTools();
  }

  changed() {
    this.app.settings.face.autoGenerated = false;
    this.app.avatar.invalidateFaces();
    this.app.save();
    this.draw();
  }

  toggle(force) {
    this.open = force ?? !this.open;
    this.el.style.display = this.open ? 'block' : 'none';
    if (this.open) this.refresh();
  }

  /** While open with preview on, the model shows the face being edited. */
  previewState() { return this.open && this.preview ? STATE_FOR_TAB[this.tab] : null; }

  refresh() {
    if (!this.open) return;
    const state = FACE_STATES.find((s) => s.id === this.tab);
    this.el.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === this.tab));
    this.el.querySelector('.fe-whole').checked = this.wholeHead;
    this.el.querySelector('.fe-sides').hidden = !this.wholeHead;
    this.el.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === this.side));
    const rig = this.app.settings.face.rig, eyes = !!rig?.useEyes, mouth = !!rig?.useMouth;
    const off = state.id === 'blink' ? eyes && 'eyes' : state.id === 'neutral' ? eyes && mouth && 'eyes and mouth' : mouth && 'mouth';
    this.el.querySelector('.fe-help').textContent = state.help + (off
      ? ` The designed ${off} ${off === 'mouth' ? 'is' : 'are'} on, so this face isn't used (Expressions → Use designed ${off === 'mouth' ? 'mouth' : 'eyes'}).`
      : state.id === 'neutral' && (eyes || mouth) ? ` The designed ${eyes ? 'eyes are' : 'mouth is'} on, so only this face's ${eyes ? 'mouth' : 'eye'} rows are used.` : '');
    const copy = this.el.querySelector('.fe-copy');
    copy.innerHTML = '<option value="">Copy from…</option>' + FACE_STATES.filter((s) => s.id !== this.tab).map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
    this.el.querySelector('.fe-layer').value = this.layer;
    this.refreshTools();
    this.refreshSwatches();
    this.draw();
  }

  refreshTools() {
    this.el.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === this.tool));
    this.el.querySelector('.fe-color').value = this.color;
  }

  refreshSwatches() {
    const extra = ['#000000', '#ffffff', '#3a1418', '#7a2530', '#d46a7e'];
    const cols = [...new Set([...this.recent, ...facePalette(this.app.skin, this.app.settings.model.showOuter), ...extra])].slice(0, 20);
    const box = this.el.querySelector('.fe-swatches');
    box.innerHTML = cols.map((c) => `<button style="background:${c}" data-c="${c}" title="${c}"></button>`).join('');
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => { this.color = b.dataset.c; this.tool = 'pencil'; this.refreshTools(); }));
  }

  draw() {
    if (!this.open) return;
    const { skin, settings } = this.app;
    const s = skin.scale;
    const data = composeState(skin, settings, STATE_FOR_TAB[this.tab]);
    this.faceImage = visibleFace(data, s, settings.model.showOuter, this.layer, this.side);
    const tmp = (this._tmp ||= document.createElement('canvas'));
    tmp.width = tmp.height = 8 * s;
    tmp.getContext('2d').putImageData(this.faceImage, 0, 0);
    const ctx = this.ctx, W = CELL * 8, n = this.n, C = W / n;   // C: one cell on screen
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, W);
    ctx.drawImage(tmp, 0, 0, W, W);
    // Grid: every cell, and stronger on whole skin pixels when cells are finer (HD).
    ctx.lineWidth = 1;
    for (let i = 1; i < n; i++) {
      ctx.strokeStyle = i % (n / 8) ? 'rgba(0,0,0,0.18)' : 'rgba(0,0,0,0.35)';
      const x = Math.round(i * C) + 0.5;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, W); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, x); ctx.lineTo(W, x); ctx.stroke();
    }
    if (this.tab === 'blink' && this.side === 'front') {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, W); ctx.stroke(); ctx.setLineDash([]);
    }
    // Outer layer view: hatch the squares where the outer layer is empty (the inner face shows through).
    if (this.layer === 'outer') {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
      const [su, sv] = HEAD_SIDES[this.side], t = (8 * s) / n;
      for (let i = 0; i < n * n; i++) {
        const k = ((sv * s + Math.floor(Math.floor(i / n) * t)) * data.width + (32 + su) * s + Math.floor((i % n) * t)) * 4;
        if (data.data[k + 3] >= 128) continue;
        const x = (i % n) * C, y = Math.floor(i / n) * C;
        ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(x, y, C, C);
        ctx.beginPath();
        for (let d = 8; d < C * 2; d += 8) { ctx.moveTo(x + Math.max(0, d - C), y + Math.min(d, C)); ctx.lineTo(x + Math.min(d, C), y + Math.max(0, d - C)); }
        ctx.stroke();
      }
    }
    // Corner marks on painted squares
    const p = this.patch() ? resizePatch(this.patch(), n) : [], mark = Math.min(10, C / 2);
    for (let i = 0; i < n * n; i++) {
      if (!p[i]) continue;
      const x = (i % n) * C, y = Math.floor(i / n) * C;
      ctx.fillStyle = '#d4685a';
      ctx.beginPath(); ctx.moveTo(x + C, y); ctx.lineTo(x + C, y + mark); ctx.lineTo(x + C - mark, y); ctx.fill();
    }
    if (this.hover >= 0) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.strokeRect((this.hover % n) * C + 1, Math.floor(this.hover / n) * C + 1, C - 2, C - 2);
    }
  }
}

export { autoPatches };
