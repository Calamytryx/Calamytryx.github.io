// Pixel editor for the expression faces (Normal / Eyes closed / Talking / Wide).
import { FACE_STATES, HEAD_SIDES, emptyPatch, composeState, visibleFace, facePalette, autoPatches } from './faces.js';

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
  /** The patch being edited: this face's front (the face) or another side of the head. */
  patch(create = false) {
    if (this.side === 'front') return create ? (this.patches[this.tab] ||= emptyPatch()) : this.patches[this.tab];
    const sides = (this.app.settings.face.sides ||= {});
    if (!create) return sides[this.tab]?.[this.side];
    return ((sides[this.tab] ||= {})[this.side] ||= emptyPatch());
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
      const c = Math.floor(((e.clientX - r.left) / r.width) * 8), row = Math.floor(((e.clientY - r.top) / r.height) * 8);
      return c >= 0 && c < 8 && row >= 0 && row < 8 ? row * 8 + c : -1;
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
    const s = this.app.skin.scale;
    const c = i % 8, r = i >> 3;
    const k = ((r * s) * img.width + c * s) * 4;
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
    this.el.querySelector('.fe-help').textContent = state.help;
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
    const ctx = this.ctx, W = CELL * 8;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, W);
    ctx.drawImage(tmp, 0, 0, W, W);
    // Grid
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 8; i++) {
      ctx.beginPath(); ctx.moveTo(i * CELL + 0.5, 0); ctx.lineTo(i * CELL + 0.5, W); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * CELL + 0.5); ctx.lineTo(W, i * CELL + 0.5); ctx.stroke();
    }
    if (this.tab === 'blink' && this.side === 'front') {
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, W); ctx.stroke(); ctx.setLineDash([]);
    }
    // Outer layer view: hatch the squares where the outer layer is empty (the inner face shows through).
    if (this.layer === 'outer') {
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
      for (let i = 0; i < 64; i++) {
        const [su, sv] = HEAD_SIDES[this.side];
        const k = (((sv + (i >> 3)) * s) * data.width + (32 + su + i % 8) * s) * 4;
        if (data.data[k + 3] >= 128) continue;
        const x = (i % 8) * CELL, y = (i >> 3) * CELL;
        ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(x, y, CELL, CELL);
        ctx.beginPath();
        for (let d = 8; d < CELL * 2; d += 8) { ctx.moveTo(x + Math.max(0, d - CELL), y + Math.min(d, CELL)); ctx.lineTo(x + Math.min(d, CELL), y + Math.max(0, d - CELL)); }
        ctx.stroke();
      }
    }
    // Corner marks on painted squares
    const p = this.patch() || [];
    for (let i = 0; i < 64; i++) {
      if (!p[i]) continue;
      const x = (i % 8) * CELL, y = (i >> 3) * CELL;
      ctx.fillStyle = '#d4685a';
      ctx.beginPath(); ctx.moveTo(x + CELL, y); ctx.lineTo(x + CELL, y + 10); ctx.lineTo(x + CELL - 10, y); ctx.fill();
    }
    if (this.hover >= 0) {
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
      ctx.strokeRect((this.hover % 8) * CELL + 1, (this.hover >> 3) * CELL + 1, CELL - 2, CELL - 2);
    }
  }
}

export { autoPatches };
