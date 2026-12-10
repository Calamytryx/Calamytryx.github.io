// Expression faces. Each expression is an 8×8 "patch" over the front of the head:
// null = keep the skin's pixel, '#rrggbb' = paint this colour there.
// Each face paints on one layer (settings.face.layers): 'auto' = whichever layer shows at that
// pixel (outer wins), 'inner' = the face itself (under sunglasses / masks), 'outer' = the hat
// layer. Then the head is rebuilt from the patched skin, so they work in every render style.

export const FACE_STATES = [
  { id: 'neutral',    label: 'Normal',      help: 'Always applied. Change your default face here without editing the skin file.' },
  { id: 'blink',      label: 'Eyes closed', help: 'Shown when you blink. The left half of the grid is one eye and the right half is the other, so winks work.' },
  { id: 'mouthQuiet', label: 'Talking',     help: 'Shown while the microphone hears you talking.' },
  { id: 'mouthLoud',  label: 'Wide',        help: 'Shown when you are loud: mouth and eyes wide open. Leave it empty to reuse the Talking face.' },
];

export const emptyPatch = () => Array(64).fill(null);

// Hand-painted faces for the default skin (src/default-skin.png): cell index (row * 8 + column) -> colour.
// Other skins get faces guessed from the skin instead (autoPatches).
//   Normal       lash-lined eyes with a red iris, small closed mouth
//   Eyes closed  the eyes become a lash line (it covers the wide eyes too, so a blink always wins)
//   Talking      small open mouth with a tongue
//   Wide         big open mouth and wide-open eyes
const SKIN = '#b4846d', LASH = '#1a1220', WHITE = '#e9e5e1', IRIS = '#d11c1c', LIP = '#4a1c1c', INSIDE = '#220b0f', TONGUE = '#8a2a35';
const at = (row, cols, colour) => Object.fromEntries(cols.map((c) => [row * 8 + c, colour]));
const DEFAULT_FACE_CELLS = {
  neutral: {
    ...at(4, [1, 2, 5, 6], LASH),                         // upper lash line
    ...at(5, [1, 6], WHITE), ...at(5, [2, 5], IRIS),      // white outside, iris on the inside
    ...at(6, [3, 4], LIP),                                // closed mouth
  },
  blink: {
    ...at(3, [1, 2, 5, 6], SKIN), ...at(4, [1, 2, 5, 6], SKIN),
    ...at(5, [1, 2, 5, 6], LASH),                         // closed eye = one dark line
  },
  mouthQuiet: { ...at(6, [3, 4], INSIDE), ...at(7, [3, 4], TONGUE) },
  mouthLoud: {
    ...at(3, [1, 2, 5, 6], WHITE),                        // eyes three rows tall
    ...at(4, [1, 6], WHITE), ...at(4, [2, 5], IRIS),
    ...at(5, [1, 2, 5, 6], WHITE),
    ...at(6, [2, 3, 4, 5], INSIDE),                       // mouth four wide, two tall
    ...at(7, [2, 5], INSIDE), ...at(7, [3, 4], TONGUE),
  },
};
export function defaultSkinPatches() {
  const out = {};
  for (const [state, cells] of Object.entries(DEFAULT_FACE_CELLS)) {
    out[state] = emptyPatch();
    for (const [i, c] of Object.entries(cells)) out[state][i] = c;
  }
  return out;
}
export const isEmpty = (p) => !p || p.every((v) => !v);

const hexToRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const rgbToHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

function texel(data, x, y) {
  const k = (y * data.width + x) * 4;
  return [data.data[k], data.data[k + 1], data.data[k + 2], data.data[k + 3]];
}

// The six 8×8 sides of the head in the skin file (inner layer; the outer layer is 32 pixels to
// the right). Left / right are the character's own. Face patches are the front side; the
// other sides live in settings.face.sides[faceId][side].
export const HEAD_SIDES = {
  front: [8, 8], back: [24, 8], left: [16, 8], right: [0, 8], top: [8, 0], bottom: [16, 0],
};

/** Is the outer (hat) layer covering skin pixel (u, v) of the inner layer? */
function outerCovers(data, s, u, v, showOuter) {
  return showOuter && texel(data, (32 + u) * s, v * s)[3] >= 128;
}

/**
 * Paint a patch onto one side of the head in a copy of the skin, on layer 'auto' | 'inner' | 'outer'.
 * colFilter limits which columns are applied.
 */
function applyPatch(data, orig, s, patch, showOuter, layer, colFilter, side = 'front') {
  if (!patch) return;
  const [su, sv] = HEAD_SIDES[side];
  for (let i = 0; i < 64; i++) {
    const col = patch[i];
    if (!col) continue;
    const c = i % 8, r = i >> 3;
    if (colFilter && !colFilter(c)) continue;
    const outer = layer === 'outer' || (layer !== 'inner' && outerCovers(orig, s, su + c, sv + r, showOuter));
    const u = (outer ? 32 : 0) + su + c, v = sv + r;
    const [R, G, B] = hexToRgb(col);
    for (let y = v * s; y < (v + 1) * s; y++) for (let x = u * s; x < (u + 1) * s; x++) {
      const k = (y * data.width + x) * 4;
      data.data[k] = R; data.data[k + 1] = G; data.data[k + 2] = B; data.data[k + 3] = 255;
    }
  }
}

/**
 * Skin pixels for one expression state.
 * state: { eyeR: bool (character's right eye = left half of grid), eyeL: bool, mouth: 0|1|2 }
 */
export function composeState(skin, settings, state) {
  const src = skin.data, s = skin.scale, showOuter = settings.model.showOuter;
  const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
  const P = settings.face.patches || {};
  const layer = (id) => settings.face.layers?.[id] || 'auto';
  // The rest of the head (whole-head editing): every side but the front.
  const sides = (id) => {
    for (const [side, patch] of Object.entries(settings.face.sides?.[id] || {})) {
      if (side !== 'front' && HEAD_SIDES[side]) applyPatch(out, src, s, patch, showOuter, layer(id), null, side);
    }
  };
  applyPatch(out, src, s, P.neutral, showOuter, layer('neutral'));
  sides('neutral');
  if (state.mouth) {
    const id = state.mouth === 2 && !isEmpty(P.mouthLoud) ? 'mouthLoud' : 'mouthQuiet';
    applyPatch(out, src, s, P[id], showOuter, layer(id));
    sides(id);
  }
  // Eyes last: a blink also hides the wide eyes of the Wide face.
  if (state.eyeR) applyPatch(out, src, s, P.blink, showOuter, layer('blink'), (c) => c < 4);
  if (state.eyeL) applyPatch(out, src, s, P.blink, showOuter, layer('blink'), (c) => c >= 4);
  if (state.eyeR || state.eyeL) sides('blink');
  return out;
}

/**
 * One side of the head (8s × 8s texels; the front by default) of composed skin data, as ImageData:
 * as it shows ('auto'), the inner layer alone, or the outer layer (the inner one where the outer is empty).
 */
export function visibleFace(data, s, showOuter, layer = 'auto', side = 'front') {
  const n = 8 * s, [su, sv] = HEAD_SIDES[side];
  const img = new ImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const o = texel(data, (32 + su) * s + x, sv * s + y);
    const useOuter = layer === 'outer' || (layer === 'auto' && showOuter);
    const px = useOuter && o[3] >= 128 ? o : texel(data, su * s + x, sv * s + y);
    const k = (y * n + x) * 4;
    img.data[k] = px[0]; img.data[k + 1] = px[1]; img.data[k + 2] = px[2]; img.data[k + 3] = 255;
  }
  return img;
}

/** 8×8 grid of visible face colours as [r,g,b] (top-left texel of each pixel). */
function faceGrid(skin, showOuter) {
  const s = skin.scale, g = [];
  for (let r = 0; r < 8; r++) {
    g.push([]);
    for (let c = 0; c < 8; c++) {
      const o = texel(skin.data, (40 + c) * s, (8 + r) * s);
      g[r].push((showOuter && o[3] >= 128 ? o : texel(skin.data, (8 + c) * s, (8 + r) * s)).slice(0, 3));
    }
  }
  return g;
}

/** Distinct colours on the face, most common first (for the editor palette). */
export function facePalette(skin, showOuter) {
  const counts = new Map();
  for (const row of faceGrid(skin, showOuter)) for (const rgb of row) {
    const h = rgbToHex(...rgb);
    counts.set(h, (counts.get(h) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
}

/** Guess where the eyes and mouth are and make starter expression faces. */
export function autoPatches(skin, showOuter) {
  const g = faceGrid(skin, showOuter);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // Skin tone = most common colour in the lower 6 rows.
  const counts = new Map();
  for (let r = 2; r < 8; r++) for (let c = 0; c < 8; c++) {
    const k = g[r][c].join(',');
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const skinTone = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
  const isSkin = (rgb) => dist(rgb, skinTone) < 45;
  const whiteish = (rgb) => Math.min(...rgb) > 170 && Math.max(...rgb) - Math.min(...rgb) < 60;

  // Eye row: has white-ish pixels and/or features on both halves; prefer row 4.
  let eyeRow = 4, best = -Infinity;
  for (let r = 2; r <= 5; r++) {
    const feats = [1, 2, 3, 4, 5, 6].filter((c) => !isSkin(g[r][c]));
    const whites = feats.filter((c) => whiteish(g[r][c])).length;
    const both = feats.some((c) => c < 4) && feats.some((c) => c >= 4);
    const score = whites * 3 + (both ? 2 : 0) - Math.abs(r - 4) * 0.75;
    if (feats.length && score > best) { best = score; eyeRow = r; }
  }
  let eyeCols = [1, 2, 3, 4, 5, 6].filter((c) => !isSkin(g[eyeRow][c]));
  if (!eyeCols.length) eyeCols = [1, 2, 5, 6];

  // Mouth row: features in the middle columns below the eyes; prefer row 6.
  let mouthRow = 6, mBest = -Infinity;
  for (let r = eyeRow + 1; r <= 7; r++) {
    const n = [2, 3, 4, 5].filter((c) => !isSkin(g[r][c])).length;
    const score = n + (r === 6 ? 1.5 : 0);
    if (n && score > mBest) { mBest = score; mouthRow = r; }
  }
  let mouthCols = [2, 3, 4, 5].filter((c) => !isSkin(g[mouthRow][c]));
  if (mouthCols.length < 2) mouthCols = [3, 4];
  const row2 = mouthRow < 7 ? mouthRow + 1 : mouthRow - 1;

  const lid = rgbToHex(...skinTone.map((v) => v * 0.82));
  const blink = emptyPatch(), quiet = emptyPatch(), loud = emptyPatch();
  for (const c of eyeCols) blink[eyeRow * 8 + c] = lid;
  for (const c of mouthCols) { quiet[mouthRow * 8 + c] = '#3a1418'; loud[mouthRow * 8 + c] = '#3a1418'; loud[row2 * 8 + c] = '#7a2530'; }
  return { neutral: emptyPatch(), blink, mouthQuiet: quiet, mouthLoud: loud };
}
