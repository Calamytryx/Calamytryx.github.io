// Builds a 3D Minecraft character from a skin as voxel geometry.
// Units: 1 world unit = 1 Minecraft pixel. The model faces +Z, Y is up,
// feet at y = 0. The character's right side is at -X.
import * as THREE from 'three';
import { composeState, skinTone } from './faces.js';
import { Nametag } from './nametag.js';
import { FaceRig, rigInput, mouthRow } from './facerig.js';

/**
 * The six faces of a Minecraft "box UV" part of size W×H×D texels.
 * su/sv: offset of the face's strip inside the part's texture block.
 * cell(i, j): which grid cell (cx, cy, cz) texture pixel (i, j) of the strip belongs to.
 */
export function faceSpecs(W, H, D) {
  return [
    { name: 'right',  axis: 0, sign: -1, su: 0,         sv: D, cols: D, rows: H, cell: (i, j) => [0, H - 1 - j, i] },
    { name: 'front',  axis: 2, sign: 1,  su: D,         sv: D, cols: W, rows: H, cell: (i, j) => [i, H - 1 - j, D - 1] },
    { name: 'left',   axis: 0, sign: 1,  su: D + W,     sv: D, cols: D, rows: H, cell: (i, j) => [W - 1, H - 1 - j, D - 1 - i] },
    { name: 'back',   axis: 2, sign: -1, su: 2 * D + W, sv: D, cols: W, rows: H, cell: (i, j) => [W - 1 - i, H - 1 - j, 0] },
    { name: 'top',    axis: 1, sign: 1,  su: D,         sv: 0, cols: W, rows: D, cell: (i, j) => [i, H - 1, j] },
    { name: 'bottom', axis: 1, sign: -1, su: D + W,     sv: 0, cols: W, rows: D, cell: (i, j) => [i, 0, j] },
  ];
}

// Part layout: size in MC pixels, base/outer texture origins, and the box's
// min corner relative to its pivot group. Arms get their width at build time.
function partDefs(slim) {
  const aw = slim ? 3 : 4;
  return {
    head:     { size: [8, 8, 8],   uv: [0, 0],   outer: [32, 0],  min: [-4, 0, -4],      inflate: 0.5 },
    body:     { size: [8, 12, 4],  uv: [16, 16], outer: [16, 32], min: [-4, 0, -2],      inflate: 0.25 },
    rightArm: { size: [aw, 12, 4], uv: [40, 16], outer: [40, 32], min: [-aw / 2, -10, -2], inflate: 0.25 },
    leftArm:  { size: [aw, 12, 4], uv: [32, 48], outer: [48, 48], min: [-aw / 2, -10, -2], inflate: 0.25 },
    rightLeg: { size: [4, 12, 4],  uv: [0, 16],  outer: [0, 32],  min: [-2, -12, -2],    inflate: 0.25 },
    leftLeg:  { size: [4, 12, 4],  uv: [16, 48], outer: [0, 48],  min: [-2, -12, -2],    inflate: 0.25 },
  };
}

const _c = new THREE.Color();
const _idleQ = new THREE.Quaternion(), _armQ = new THREE.Quaternion();
function srgb(r, g, b) { _c.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace); return [_c.r, _c.g, _c.b]; }

class GeoBuffer {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.idx = []; }
  // One axis-aligned face of a box centred at c with half-sizes hs.
  boxFace(c, hs, axis, sign, color, flip = false) {
    const a1 = (axis + 1) % 3, a2 = (axis + 2) % 3;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    if ((sign < 0) !== flip) corners.reverse();
    const base = this.pos.length / 3;
    const n = [0, 0, 0]; n[axis] = flip ? -sign : sign;
    for (const [s1, s2] of corners) {
      const p = [c[0], c[1], c[2]];
      p[axis] += sign * hs[axis];
      p[a1] += s1 * hs[a1];
      p[a2] += s2 * hs[a2];
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(color[0], color[1], color[2]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  box(c, hs, color) { for (let a = 0; a < 3; a++) { this.boxFace(c, hs, a, 1, color); this.boxFace(c, hs, a, -1, color); } }
  toGeometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Builds base + outer layer geometry for one body part. */
function buildPart(def, skin, opts) {
  const s = skin.scale, e = 1 / s;               // texels per MC pixel, MC pixels per texel
  const [W, H, D] = def.size.map((v) => v * s);  // grid size in texels
  const dims = def.size;                           // size in world units
  const P0 = def.min;
  const img = skin.data;
  const px = (x, y) => { const k = (y * img.width + x) * 4; return [img.data[k], img.data[k + 1], img.data[k + 2], img.data[k + 3]]; };
  const vs = opts.voxelSize;
  const buf = new GeoBuffer();
  const specs = faceSpecs(W, H, D);

  // ---- Base layer: one voxel per surface cell, each face coloured by its own texture pixel.
  const cells = new Map();
  let avg = [0, 0, 0], n = 0;
  const [bu, bv] = def.uv.map((v) => v * s);
  for (const f of specs) {
    for (let j = 0; j < f.rows; j++) for (let i = 0; i < f.cols; i++) {
      const [r, g, b] = px(bu + f.su + i, bv + f.sv + j);
      const cell = f.cell(i, j);
      const key = cell[0] + W * (cell[1] + H * cell[2]);
      let entry = cells.get(key);
      if (!entry) cells.set(key, (entry = { cell, faces: {} }));
      entry.faces[f.axis * 2 + (f.sign > 0 ? 1 : 0)] = srgb(r, g, b);
      avg[0] += r; avg[1] += g; avg[2] += b; n++;
    }
  }
  const hsBase = [vs * e / 2, vs * e / 2, vs * e / 2];
  for (const { cell, faces } of cells.values()) {
    const c = [0, 1, 2].map((a) => P0[a] + (cell[a] + 0.5) * e);
    const faceKeys = Object.keys(faces).map(Number);
    for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
      const fk = axis * 2 + (sign > 0 ? 1 : 0);
      if (faces[fk]) { buf.boxFace(c, hsBase, axis, sign, faces[fk]); continue; }
      if (vs > 0.999) continue;                                   // solid: no inner walls
      if (faceKeys.some((k) => (k >> 1) === axis)) continue;      // points into the part
      const other = faceKeys.find((k) => (k >> 1) !== axis) ?? faceKeys[0];
      buf.boxFace(c, hsBase, axis, sign, faces[other]);
    }
  }
  // Dark core so gaps between voxels don't show through the part.
  if (vs < 0.999) {
    const core = srgb(avg[0] / n * 0.35, avg[1] / n * 0.35, avg[2] / n * 0.35);
    const lo = P0.map((v) => v + e * 0.5), hi = P0.map((v, a) => v + dims[a] - e * 0.5);
    // Jointed parts get two core pieces so the core bends at the elbow instead of cutting across it.
    const ranges = opts.splitY !== undefined ? [[lo[1], opts.splitY], [opts.splitY, hi[1]]] : [[lo[1], hi[1]]];
    for (const [y0, y1] of ranges) {
      const c = [(lo[0] + hi[0]) / 2, (y0 + y1) / 2, (lo[2] + hi[2]) / 2];
      const hs = [Math.max((hi[0] - lo[0]) / 2, 0.05), Math.max((y1 - y0) / 2, 0.05), Math.max((hi[2] - lo[2]) / 2, 0.05)];
      buf.box(c, hs, core);
    }
  }

  // ---- Outer layer (hat / jacket / sleeves / trousers).
  const outerStart = buf.pos.length / 3;
  if (opts.showOuter) {
    const [ou, ov] = def.outer.map((v) => v * s);
    const t = opts.outerThickness;
    const center = dims.map((d, a) => P0[a] + d / 2);
    for (const f of specs) {
      const a1 = (f.axis + 1) % 3, a2 = (f.axis + 2) % 3;
      const surface = P0[f.axis] + (f.sign > 0 ? dims[f.axis] : 0);
      for (let j = 0; j < f.rows; j++) for (let i = 0; i < f.cols; i++) {
        const [r, g, b, a] = px(ou + f.su + i, ov + f.sv + j);
        if (a < 128) continue;
        const color = srgb(r, g, b);
        const cell = f.cell(i, j);
        const c = [0, 1, 2].map((ax) => P0[ax] + (cell[ax] + 0.5) * e);
        if (opts.outerStyle === 'voxel') {
          c[f.axis] = surface + f.sign * t / 2;
          const hs = [0, 0, 0];
          hs[f.axis] = t / 2; hs[a1] = vs * e / 2; hs[a2] = vs * e / 2;
          buf.box(c, hs, color);
        } else {
          // Vanilla style: a flat textured shell inflated slightly around the part.
          const inf = def.inflate;
          const k = dims.map((d) => (d + 2 * inf) / d);
          const hs = [0, 0, 0];
          hs[a1] = vs * e / 2 * k[a1]; hs[a2] = vs * e / 2 * k[a2];
          for (const ax of [a1, a2]) c[ax] = center[ax] + (c[ax] - center[ax]) * k[ax];
          c[f.axis] = surface + f.sign * inf;
          buf.boxFace(c, hs, f.axis, f.sign, color);
          buf.boxFace(c, hs, f.axis, f.sign, color, true);   // inside of the shell
        }
      }
    }
  }
  const geo = buf.toGeometry();
  geo.userData.outerStart = outerStart;   // vertices from here on are the outer layer (see addHairSkin)
  return geo;
}

/**
 * Fake elbow: every vertex above the middle of the joint row follows the upper arm
 * (bone 0), everything below follows the forearm (bone 1). The joint row's voxels
 * straddle that line, so that row of pixels stretches when the elbow bends.
 */
function addElbowSkin(geo, splitY) {
  const pos = geo.attributes.position;
  const idx = new Uint16Array(pos.count * 4), w = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    idx[i * 4] = pos.getY(i) > splitY - 1e-4 ? 0 : 1;
    w[i * 4] = 1;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
}

/**
 * Hair: the head's base layer follows a fixed bone (0). The outer layer hangs from a chain of
 * bones that starts at the top of the head (bone 1) and goes down one pixel row per bone, each
 * vertex blended between the two nearest. Every chain bone bends a little, so the lower a
 * pixel is, the further it trails.
 */
const HAIR_ROWS = 8;
function addHairSkin(geo) {
  const pos = geo.attributes.position, start = geo.userData.outerStart;
  const idx = new Uint16Array(pos.count * 4), w = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    if (i < start) { w[i * 4] = 1; continue; }
    const r = THREE.MathUtils.clamp(HAIR_ROWS - pos.getY(i), 0, HAIR_ROWS);   // rows below the top of the head
    const k = Math.min(Math.floor(r), HAIR_ROWS - 1), f = r - k;
    idx[i * 4] = 1 + k; idx[i * 4 + 1] = 2 + k;
    w[i * 4] = 1 - f; w[i * 4 + 1] = f;
  }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
}
// How the hair trails the head: spring stiffness (rad/s) and damping ratio (< 1 overshoots a little).
const HAIR_SPRING = 12, HAIR_DAMPING = 0.4;

/** Skins mesh to bones (children of mesh) in their current pose, which becomes the rest pose. */
function bindSkin(mesh, group, bones) {
  mesh.frustumCulled = false;
  group.add(mesh);
  group.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  group.remove(mesh);
}

const X_AXIS = new THREE.Vector3(1, 0, 0);
const _elbowIdle = new THREE.Quaternion();

/** The rigged avatar: pivot groups + meshes. The head is rebuilt per expression. */
export class Avatar {
  constructor() {
    this.root = new THREE.Group();
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
    this.unlitMaterial = new THREE.MeshBasicMaterial({ vertexColors: true });
    this.groups = {
      rightLeg: new THREE.Group(), leftLeg: new THREE.Group(), torso: new THREE.Group(),
      body: new THREE.Group(), rightArm: new THREE.Group(), leftArm: new THREE.Group(), head: new THREE.Group(),
    };
    const g = this.groups;
    g.rightLeg.position.set(-2, 12, 0);
    g.leftLeg.position.set(2, 12, 0);
    g.torso.position.set(0, 12, 0);
    g.head.position.set(0, 12, 0);
    this.root.add(g.rightLeg, g.leftLeg, g.torso);
    g.torso.add(g.body, g.rightArm, g.leftArm, g.head);
    this.meshes = {};
    this.faceCache = new Map();
    this.faceKey = null;
    // Sits in world space (added to the scene by the host), positioned each frame from the head pivot.
    this.nametag = new Nametag();
    this.faceRig = new FaceRig();
    g.head.add(this.faceRig.mesh);
  }

  build(skin, settings) {
    const m = settings.model;
    this.skin = skin;
    this.settings = settings;
    this.slim = settings.skin.arms === 'auto' ? skin.slim : settings.skin.arms === 'slim';
    const defs = partDefs(this.slim);
    const aw = this.slim ? 3 : 4;
    this.groups.rightArm.position.set(-4 - aw / 2, 10, 0);
    this.groups.leftArm.position.set(4 + aw / 2, 10, 0);
    this.opts = { voxelSize: m.voxelSize, showOuter: m.showOuter, outerStyle: m.outerStyle, outerThickness: m.outerThickness };
    this.headDef = defs.head;
    this.tone = skinTone(skin, m.showOuter);   // the designed face's "cover" colour
    this.invalidateFaces();
    // Elbow joint: the row (counted from the shoulder, 0 = top) that stretches.
    // Arm groups pivot at the shoulder; the arm's top is at y = 2.
    const row = Math.max(1, Math.min(10, Math.round(m.elbowRow)));
    const splitY = 1.5 - row;                    // middle of the joint row
    this.elbows = {};
    this.hairBones = null;
    for (const [name, def] of Object.entries(defs)) {
      const old = this.meshes[name];
      if (old) { if (name !== 'head') old.geometry.dispose(); old.parent.remove(old); }
      const isArm = name === 'leftArm' || name === 'rightArm';
      const jointed = isArm && m.elbows;
      const geo = name === 'head' ? new THREE.BufferGeometry()
        : buildPart(def, skin, jointed ? { ...this.opts, splitY } : this.opts);
      let mesh;
      if (jointed) {
        addElbowSkin(geo, splitY);
        mesh = new THREE.SkinnedMesh(geo, this.material);
        const upper = new THREE.Bone(), elbow = new THREE.Bone();
        elbow.position.set(0, splitY, 0);
        upper.add(elbow);
        mesh.add(upper);
        bindSkin(mesh, this.groups[name], [upper, elbow]);
        this.elbows[name === 'leftArm' ? 'left' : 'right'] = elbow;
      } else if (name === 'head' && m.hair) {
        // The head's geometry comes later (setFace), with addHairSkin's weights for these bones.
        mesh = new THREE.SkinnedMesh(geo, this.material);
        const bones = [new THREE.Bone()];
        mesh.add(bones[0]);
        for (let j = 0; j <= HAIR_ROWS; j++) {
          const b = new THREE.Bone();
          b.position.y = j ? -1 : HAIR_ROWS;    // the chain starts at the top of the head
          (j ? bones[j] : mesh).add(b);
          bones.push(b);
        }
        bindSkin(mesh, this.groups.head, bones);
        this.hairBones = bones.slice(2);        // every chain bone below the top one bends
      } else {
        mesh = new THREE.Mesh(geo, this.material);
      }
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.name = name;
      this.meshes[name] = mesh;
      this.groups[name].add(mesh);
    }
    this.setFace({ eyeR: false, eyeL: false, mouth: 0 });
    this.applyMaterial(settings);
    this.groups.rightLeg.visible = this.groups.leftLeg.visible = m.showLegs;
    this.root.scale.setScalar(m.scale);
  }

  applyMaterial(settings) {
    const m = settings.model;
    this.material.roughness = m.roughness;
    const mat = m.shading === 'unlit' ? this.unlitMaterial : this.material;
    for (const mesh of Object.values(this.meshes)) mesh.material = mat;
  }

  // ---- Face expressions -------------------------------------------------
  // Each combination of (right eye, left eye, mouth level) gets its own head
  // geometry, built from the skin with the painted expression faces applied.
  // Built on first use and cached, so switching is instant.

  invalidateFaces() {
    for (const geo of this.faceCache.values()) geo.dispose();
    this.faceCache.clear();
    this.faceKey = null;
  }

  setFace(state) {
    const mixed = !!state.designedEyes !== !!state.designedMouth;   // the face is split at the mouth's first row
    const key = `${+!!state.eyeR}${+!!state.eyeL}${state.mouth | 0}${+!!state.designedEyes}${+!!state.designedMouth}${mixed ? mouthRow(this.settings.face.rig) : ''}`;
    if (key === this.faceKey || !this.meshes.head) return;
    let geo = this.faceCache.get(key);
    if (!geo) {
      const data = composeState(this.skin, this.settings, state);
      geo = buildPart(this.headDef, { ...this.skin, data }, this.opts);
      if (this.hairBones) addHairSkin(geo);
      this.faceCache.set(key, geo);
    }
    this.meshes.head.geometry = geo;
    this.faceKey = key;
  }

  /** pose: { headYaw, headPitch, headRoll, lean, blinkL, blinkR, mouthLevel, talk, t } */
  update(pose, settings) {
    const g = this.groups, a = settings.animation, tr = settings.tracking;
    const t = pose.t;
    const follow = tr.bodyFollow;
    const breath = Math.sin(t * 1.6) * 0.18 * a.breathing;
    const talk = pose.talk || 0;

    g.torso.rotation.set(0, pose.headYaw * follow, pose.lean + pose.headRoll * 0.15 * follow);
    g.torso.position.y = 12 + breath * 0.35;
    g.head.rotation.set(
      pose.headPitch + talk * (0.04 + Math.sin(t * 14) * 0.03) * a.talkBob,
      pose.headYaw * (1 - follow),
      pose.headRoll * (1 - 0.15 * follow),
      'YXZ',
    );
    const sway = a.idleSway;
    g.rightArm.rotation.set(Math.sin(t * 0.9) * 0.05 * sway, 0, -0.06 - (Math.sin(t * 1.3) * 0.03 + breath * 0.1) * sway);
    g.leftArm.rotation.set(-Math.sin(t * 0.9) * 0.05 * sway, 0, 0.06 + (Math.sin(t * 1.3 + 1) * 0.03 + breath * 0.1) * sway);
    g.rightLeg.rotation.set(0, 0, 0);
    g.leftLeg.rotation.set(0, 0, 0);

    // Tracked arms: blend from the idle pose towards the tracked rotation.
    // Arm rotations come in avatar space; the arms hang off the torso, so undo its rotation.
    for (const side of ['left', 'right']) {
      const arm = pose.arms?.[side];
      if (!arm || arm.w < 0.001) continue;
      const group = side === 'left' ? g.leftArm : g.rightArm;
      _idleQ.copy(group.quaternion);
      _armQ.copy(g.torso.quaternion).invert().multiply(arm.q);
      group.quaternion.copy(_idleQ).slerp(_armQ, arm.w);
    }

    // Elbows: a slight idle bend, blended towards the tracked bend.
    for (const side of ['left', 'right']) {
      const bone = this.elbows?.[side];
      if (!bone) continue;
      const idle = THREE.MathUtils.degToRad(a.elbowBend) + Math.sin(t * 1.1 + (side === 'left' ? 1 : 0)) * 0.04 * sway;
      _elbowIdle.setFromAxisAngle(X_AXIS, -idle);
      const arm = pose.arms?.[side];
      bone.quaternion.copy(_elbowIdle);
      if (arm && arm.w > 0.001 && arm.qe) bone.quaternion.slerp(arm.qe, arm.w);
    }

    if (this.hairBones) this.updateHair(pose, settings.model.hairAmount);
    // The designed face takes over the eyes and mouth, over the skin with its Default face (not the Normal one).
    const rig = settings.face.rig;
    this.faceRig.update(rig, rigInput(pose), this.tone, settings.model);
    const eyes = !!rig?.useEyes, mouth = !!rig?.useMouth;
    this.setFace({ eyeR: !eyes && pose.blinkR, eyeL: !eyes && pose.blinkL, mouth: mouth ? 0 : pose.mouthLevel, designedEyes: eyes, designedMouth: mouth });
  }

  /**
   * Hair hangs from the top of the head: a springy copy of the head's rotation trails the real
   * one, and the difference bends the hair, so it leans away from each turn or nod and settles.
   */
  updateHair(pose, amount) {
    const target = [pose.headPitch, pose.headYaw, pose.headRoll + pose.lean];
    const h = (this.hair ||= { t: 0, x: [0, 0, 0], v: [0, 0, 0] });
    const dt = pose.t - h.t;
    h.t = pose.t;
    if (!(dt > 0 && dt < 0.25)) { h.x = [...target]; h.v = [0, 0, 0]; }   // first frame, or back after a pause: at rest
    else for (let left = dt; left > 1e-6; left -= 1 / 120) {             // small steps keep the spring stable at low FPS
      const s = Math.min(left, 1 / 120);
      for (let a = 0; a < 3; a++) {
        h.v[a] += (HAIR_SPRING ** 2 * (target[a] - h.x[a]) - 2 * HAIR_DAMPING * HAIR_SPRING * h.v[a]) * s;
        h.x[a] += h.v[a] * s;
      }
    }
    // At amount 1 the bottom row leans at most ~17°; the bend is shared out along the chain.
    const bend = (a) => THREE.MathUtils.clamp(h.x[a] - target[a], -0.6, 0.6) * 0.5 * amount / this.hairBones.length;
    for (const b of this.hairBones) b.rotation.set(bend(0), bend(1), bend(2), 'YXZ');
  }

  /** Place the nametag in world space. Must run after update() and before render(). */
  updateNametag(camera, settings) {
    const n = settings.nametag;
    if (!n?.enabled) { this.nametag.group.visible = false; return; }
    // The typed name; else a username from settings imported from the website version; else "Player".
    const text = n.text?.trim() || settings.skin.username?.trim() || 'Player';
    this.nametag.group.visible = true;
    this.nametag.setText(text, {
      fontSize: n.fontSize, color: n.color, bgColor: n.bgColor,
      bgAlpha: n.bgAlpha, shadow: n.shadow, scale: n.scale, font: n.font,
    });
    this.root.updateMatrixWorld(true);
    this.nametag.update(this.groups.head, this.root.scale.x, n.mode, camera, n.offsetY);
  }
}
