// Minecraft-style nametag floating above the head.
// Rendered to a canvas and mapped onto a transparent plane that sits above
// the head in world space. Three attach modes:
//   static  — billboard; always faces the camera (always on top)
//   rotate  — follows head yaw only; stays upright (always on top)
//   flat3d  — rigidly attached to the head; rotates with every head motion (gets occluded by the head)
import * as THREE from 'three';

const _headPos = new THREE.Vector3();
const _headQ = new THREE.Quaternion();
const _tmpV = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _euler = new THREE.Euler();

function hexToRgb(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0];
}

// Minecraft-style font: Monocraft (SIL OFL 1.1, bundled in src/fonts/, see Monocraft-LICENSE.txt).
// Loaded once, on first use; until then (or if it fails) the clean font is used.
const MC_FONT = 'Monocraft';
let mcFontLoad = null;
let mcFontReady = false;
function loadMinecraftFont() {
  return (mcFontLoad ||= new FontFace(MC_FONT, 'url(./src/fonts/Monocraft.ttf)').load()
    .then((face) => { document.fonts.add(face); mcFontReady = true; return true; })
    .catch((e) => { console.warn('Nametag: could not load the Minecraft font, using the clean font', e); return false; }));
}

function makeTexture(canvas) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.NearestFilter;
  t.minFilter = THREE.LinearFilter;
  return t;
}

export class Nametag {
  constructor() {
    this.group = new THREE.Group();
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.canvas.width = 2; this.canvas.height = 2;
    this.texture = makeTexture(this.canvas);
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture, transparent: true, depthWrite: false,
      side: THREE.DoubleSide, alphaTest: 0.01, toneMapped: false,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.material);
    this.mesh.renderOrder = 999;
    this.group.add(this.mesh);
    this.group.visible = false;
    this.state = {};
  }

  /** Rebuild the canvas when the text or styling changes. */
  setText(text, opts) {
    const o = {
      text: String(text ?? ''),
      fontSize: opts.fontSize ?? 48,
      color: opts.color ?? '#ffffff',
      bgColor: opts.bgColor ?? '#000000',
      bgAlpha: opts.bgAlpha ?? 0.3,
      shadow: opts.shadow !== false,
      scale: opts.scale ?? 1,
      font: opts.font === 'clean' ? 'clean' : 'minecraft',
    };
    const s = this.state;
    if (s.text === o.text && s.fontSize === o.fontSize && s.color === o.color
      && s.bgColor === o.bgColor && s.bgAlpha === o.bgAlpha && s.shadow === o.shadow && s.scale === o.scale
      && s.font === o.font) return;
    this.state = o;
    if (o.font === 'minecraft' && !mcFontReady) {
      // Draw with the clean font for now, and again once the Minecraft font has loaded.
      loadMinecraftFont().then((ok) => { if (ok && this.state.font === 'minecraft') this.render(); });
    }
    this.render();
  }

  render() {
    const { text, fontSize, color, bgColor, bgAlpha, shadow, scale, font: face } = this.state;
    // Clean: monospace fallback stack. Avoid `ui-monospace`: it's not resolved on every platform
    // and measureText can disagree with fillText when the family is unknown, which clips text.
    // Minecraft: Monocraft at normal weight (a synthetic bold would smear the pixel shapes).
    const font = face === 'minecraft' && mcFontReady
      ? `${fontSize}px ${MC_FONT}, Consolas, "Courier New", monospace`
      : `bold ${fontSize}px Consolas, "Courier New", monospace`;
    const ctx = this.ctx;
    const label = text && text.length ? text : ' ';
    ctx.font = font;
    const metrics = ctx.measureText(label);
    // A small safety margin so bold glyphs never clip on the right edge of the canvas.
    const textW = Math.ceil(metrics.width) + Math.max(4, Math.ceil(fontSize * 0.1));
    const padX = Math.round(fontSize * 0.4);
    const padY = Math.round(fontSize * 0.22);
    const shadowOff = shadow ? Math.max(2, Math.round(fontSize / 12)) : 0;
    const contentW = Math.max(2, textW + padX * 2);
    const contentH = Math.max(2, fontSize + padY * 2);
    const w = contentW + shadowOff;
    const h = contentH + shadowOff;

    // If the canvas dimensions change, three.js's GPU texture is sized for the OLD canvas;
    // re-uploading to it can leave stale pixels from the previous render. Dispose and
    // rebuild the texture so the GPU allocates a fresh one at the new size.
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.texture.dispose();
      this.texture = makeTexture(this.canvas);
      this.material.map = this.texture;
      this.material.needsUpdate = true;
    }
    // Setting canvas.width/height also wipes every context property, so re-apply them.
    ctx.clearRect(0, 0, w, h);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';

    const [br, bg, bb] = hexToRgb(bgColor);
    ctx.fillStyle = `rgba(${br}, ${bg}, ${bb}, ${bgAlpha})`;
    ctx.fillRect(0, 0, contentW, contentH);

    const cx = contentW / 2;
    const cy = contentH / 2;
    if (shadow) {
      // Minecraft-style drop shadow: the same text in a darker colour, offset down-right.
      const [tr, tg, tb] = hexToRgb(color);
      ctx.fillStyle = `rgb(${tr >> 2}, ${tg >> 2}, ${tb >> 2})`;
      ctx.fillText(label, cx + shadowOff, cy + shadowOff);
    }
    ctx.fillStyle = color;
    ctx.fillText(label, cx, cy);
    this.texture.needsUpdate = true;

    // World-space height roughly matches 3 MC pixels at scale = 1.
    const worldH = 3 * scale;
    const worldW = worldH * (w / h);
    this.mesh.scale.set(worldW, worldH, 1);
  }

  /** Place the nametag in world space using the head pivot and the chosen mode. */
  update(headGroup, rootScale, mode, camera, offsetY = 10) {
    const grp = this.group;
    headGroup.getWorldPosition(_headPos);
    headGroup.getWorldQuaternion(_headQ);
    const off = offsetY * rootScale;

    // In flat3d the nametag is physically attached to the head, so it should be hidden
    // when the head is in front of it (depth-tested). In static/rotate it behaves like a
    // Minecraft player nametag: always drawn on top of everything.
    this.material.depthTest = mode === 'flat3d';

    if (mode === 'flat3d') {
      // Rigidly stuck above the head: position and orientation both follow the head.
      _tmpV.set(0, off, 0).applyQuaternion(_headQ).add(_headPos);
      grp.position.copy(_tmpV);
      grp.quaternion.copy(_headQ);
    } else {
      // Stays directly above the head pivot; head rotation does not move it.
      grp.position.set(_headPos.x, _headPos.y + off, _headPos.z);
      if (mode === 'rotate') {
        // Keep only the Y rotation of the head.
        _euler.setFromQuaternion(_headQ, 'YXZ');
        _euler.x = 0; _euler.z = 0;
        grp.quaternion.setFromEuler(_euler);
      } else {
        // Static billboard: face the camera.
        camera.getWorldPosition(_camPos);
        _mat.lookAt(_camPos, grp.position, camera.up);
        grp.quaternion.setFromRotationMatrix(_mat);
      }
    }
    grp.scale.setScalar(rootScale);
  }
}
