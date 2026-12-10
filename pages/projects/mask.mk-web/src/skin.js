// Skin loading: file upload, legacy 64x32 conversion,
// slim-arm detection, and a built-in placeholder skin.
import { faceSpecs } from './model.js';

const SKIN_KEY = 'mcvt.skin.v1';

// What counts as a skin: a PNG (like Minecraft itself requires), 64×64 or legacy 64×32,
// or an HD multiple of those up to 1024 wide. Checked from the file's own bytes before the
// browser decodes it, so a huge or fake image is turned away without being loaded.
export const MAX_SKIN_SIZE = 1024;          // pixels wide
export const MAX_SKIN_BYTES = 1024 * 1024;  // file size
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width/height a skin may have. */
export function validSkinSize(w, h) {
  return Number.isInteger(w) && w >= 64 && w <= MAX_SKIN_SIZE && w % 64 === 0 && (h === w || h * 2 === w);
}

/**
 * Checks the first bytes of a file: PNG signature, then the IHDR header's width and height.
 * Throws "Not a Minecraft skin: …" for anything else. Returns { width, height }.
 */
export function checkSkinPng(bytes) {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    throw new Error('Not a Minecraft skin: skins are PNG files');
  }
  const be32 = (i) => ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + (bytes[i + 2] << 8) + bytes[i + 3];
  const ihdr = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (be32(8) !== 13 || ihdr !== 'IHDR') throw new Error('Not a Minecraft skin: the PNG file is damaged');
  const width = be32(16), height = be32(20);
  if (!validSkinSize(width, height)) {
    throw new Error(`Not a Minecraft skin: expected 64×64 or 64×32 (or HD multiples up to ${MAX_SKIN_SIZE}), got ${width}×${height}`);
  }
  return { width, height };
}

async function checkSkinBlob(blob) {
  checkSkinPng(new Uint8Array(await blob.slice(0, 32).arrayBuffer()));   // shape first: a dropped photo becomes the background
  if (blob.size > MAX_SKIN_BYTES) throw new Error(`That skin file is too large (max ${MAX_SKIN_BYTES / 1024 / 1024} MB)`);
}

/** A skin from a data URL (saved, imported or received). Only real PNG skins are accepted. */
export async function skinFromDataURL(url) {
  const m = typeof url === 'string' && url.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!m) throw new Error('Not a Minecraft skin: skins are PNG files');
  if (m[1].length * 0.75 > MAX_SKIN_BYTES) throw new Error('That skin is too large');
  checkSkinPng(Uint8Array.from(atob(m[1].slice(0, 44)), (c) => c.charCodeAt(0)));
  return prepareSkin(await loadImage(url));
}

/** Result: { canvas, data (ImageData), scale (texels per MC pixel), slim, dataURL } */
export function prepareSkin(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!validSkinSize(w, h)) {
    throw new Error(`Not a Minecraft skin: expected 64×64 or 64×32 (or HD multiples up to ${MAX_SKIN_SIZE}), got ${w}×${h}`);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = w;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, w, w);
  ctx.drawImage(img, 0, 0);
  if (h === w / 2) convertLegacy(ctx, w);
  const data = ctx.getImageData(0, 0, w, w);
  const scale = w / 64;
  return { canvas, data, scale, slim: detectSlim(data, scale), dataURL: canvas.toDataURL('image/png') };
}

// Old 64x32 skins have no separate left arm/leg: mirror the right ones across.
function convertLegacy(ctx, width) {
  const s = width / 64;
  const copy = (sx, sy, w, h, dx, dy) => {
    const d = ctx.getImageData(sx * s, sy * s, w * s, h * s);
    const out = ctx.createImageData(d.width, d.height);
    for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
      const a = (y * d.width + x) * 4, b = (y * d.width + (d.width - 1 - x)) * 4;
      for (let c = 0; c < 4; c++) out.data[b + c] = d.data[a + c];
    }
    ctx.putImageData(out, dx * s, dy * s);
  };
  copy(4, 16, 4, 4, 20, 48); copy(8, 16, 4, 4, 24, 48);
  copy(0, 20, 4, 12, 24, 52); copy(4, 20, 4, 12, 20, 52);
  copy(8, 20, 4, 12, 16, 52); copy(12, 20, 4, 12, 28, 52);
  copy(44, 16, 4, 4, 36, 48); copy(48, 16, 4, 4, 40, 48);
  copy(40, 20, 4, 12, 40, 52); copy(44, 20, 4, 12, 36, 52);
  copy(48, 20, 4, 12, 32, 52); copy(52, 20, 4, 12, 44, 52);
  // Like the game: a legacy hat layer with no transparent pixels at all is
  // treated as unused (many old skins filled it with solid black or white).
  const hat = ctx.getImageData(32 * s, 0, 32 * s, 16 * s);
  let opaque = true;
  for (let k = 3; k < hat.data.length; k += 4) if (hat.data[k] < 128) { opaque = false; break; }
  if (opaque) ctx.clearRect(32 * s, 0, 32 * s, 16 * s);
}

// Slim (Alex-style) skins leave the 4th column of the right arm's front transparent.
function detectSlim(data, s) {
  for (let y = 20 * s; y < 32 * s; y++) for (let x = 54 * s; x < 56 * s; x++) {
    if (data.data[(y * data.width + x) * 4 + 3] !== 0) return false;
  }
  return true;
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image'));
    img.src = src;
  });
}

export async function skinFromFile(file) {
  await checkSkinBlob(file);
  const url = URL.createObjectURL(file);
  try { return prepareSkin(await loadImage(url)); } finally { URL.revokeObjectURL(url); }
}


export function storeSkin(dataURL) {
  try { localStorage.setItem(SKIN_KEY, dataURL); } catch (e) { console.warn('Skin too large to remember', e); }
}
export function clearStoredSkin() { localStorage.removeItem(SKIN_KEY); }
export async function storedSkin() {
  const url = localStorage.getItem(SKIN_KEY);
  if (!url) return null;
  try { return await skinFromDataURL(url); } catch { return null; }
}

// ---------------------------------------------------------------------------
// The default skin, for new visitors and "Use default skin".
const DEFAULT_SKIN_URL = './src/default-skin.png';
let defaultSkinPromise = null;
export function defaultSkin() {
  defaultSkinPromise ||= (async () => {
    try {
      const res = await fetch(DEFAULT_SKIN_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      await checkSkinBlob(blob);
      const url = URL.createObjectURL(blob);
      try { return Object.assign(prepareSkin(await loadImage(url)), { isDefault: true }); } finally { URL.revokeObjectURL(url); }
    } catch (e) {
      console.warn('Default skin unavailable, using the built-in one', e);
      return fallbackSkin();
    }
  })();
  return defaultSkinPromise;
}

// Fallback placeholder skin (an original design), painted procedurally. Used if the
// default skin file can't be loaded.
export function fallbackSkin() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const put = (x, y, col) => { if (col) { ctx.fillStyle = col; ctx.fillRect(x, y, 1, 1); } };
  const paint = (u, v, w, h, d, fn) => {
    for (const f of faceSpecs(w, h, d)) {
      for (let j = 0; j < f.rows; j++) for (let i = 0; i < f.cols; i++) {
        put(u + f.su + i, v + f.sv + j, fn(f.name, i, j, f.cols, f.rows));
      }
    }
  };
  const SKIN = '#e3b08a', SKIN_D = '#cf9a76', HAIR = '#3d2a1e', HAIR_L = '#56402e';
  const SHIRT = '#2f9e8f', SHIRT_D = '#257f73', PANTS = '#36426e', PANTS_D = '#2b3559', SHOE = '#2a2a2e';
  const noise = (a, b, i, j) => ((i * 7 + j * 13) % 5 === 0 ? b : a);

  // Head
  paint(0, 0, 8, 8, 8, (face, i, j) => {
    if (face === 'top') return noise(HAIR, HAIR_L, i, j);
    if (face === 'bottom') return SKIN_D;
    if (face === 'back') return j < 7 ? noise(HAIR, HAIR_L, i, j) : SKIN_D;
    if (face === 'right' || face === 'left') {
      if (j < 3 || (j < 6 && (face === 'right' ? i < 4 : i > 3))) return noise(HAIR, HAIR_L, i, j);
      return SKIN;
    }
    // front
    if (j < 2) return noise(HAIR, HAIR_L, i, j);
    if (j === 2 && (i === 0 || i === 7)) return HAIR;
    if (j === 3 && (i === 1 || i === 2 || i === 5 || i === 6)) return '#6b4a35'; // brows
    if (j === 4) { if (i === 1 || i === 6) return '#ffffff'; if (i === 2 || i === 5) return '#3b6fd1'; }
    if (j === 5 && (i === 3 || i === 4)) return SKIN_D;                    // nose
    if (j === 6 && (i === 3 || i === 4)) return '#9a5547';                 // mouth
    return SKIN;
  });
  // Body
  paint(16, 16, 8, 12, 4, (face, i, j) => (j === 11 ? SHIRT_D : noise(SHIRT, SHIRT_D, i, j + 3)));
  // Arms (classic): sleeve on top 4 rows, skin below
  const arm = (face, i, j) => (face === 'top' ? SHIRT : face === 'bottom' ? SKIN_D : j < 4 ? SHIRT : SKIN);
  paint(40, 16, 4, 12, 4, arm);
  paint(32, 48, 4, 12, 4, arm);
  // Legs: trousers + shoes
  const leg = (face, i, j) => (face === 'bottom' ? SHOE : face === 'top' ? PANTS : j >= 10 ? SHOE : noise(PANTS, PANTS_D, i, j));
  paint(0, 16, 4, 12, 4, leg);
  paint(16, 48, 4, 12, 4, leg);
  // Outer layer: a little headphone band on the hat layer and a jacket hem
  paint(32, 0, 8, 8, 8, (face, i, j) => {
    if (face === 'top' && (i === 3 || i === 4)) return '#e8e8f0';
    if ((face === 'right' || face === 'left') && j < 4 && (i === 3 || i === 4)) return '#e8e8f0';
    if ((face === 'right' || face === 'left') && j >= 3 && j <= 5 && i >= 2 && i <= 5) return '#ff6b8b';
    return null;
  });
  paint(16, 32, 8, 12, 4, (face, i, j) => (face !== 'top' && face !== 'bottom' && j === 11 ? '#1d6b61' : null));
  return prepareSkin(c);
}
