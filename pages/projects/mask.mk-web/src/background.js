// Background image / video behind the 3D view. The file is kept in IndexedDB
// (photos and videos are too big for localStorage) so it survives reloads.

const DB = 'mcvt', STORE = 'files', KEY = 'background';

function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { resolve(req?.result); d.close(); };
    t.onerror = () => { reject(t.error); d.close(); };
  });
}
export const loadBackgroundFile = () => tx('readonly', (s) => s.get(KEY)).catch(() => null);
export const saveBackgroundFile = (blob) => tx('readwrite', (s) => s.put(blob, KEY));
export const clearBackgroundFile = () => tx('readwrite', (s) => s.delete(KEY));

/** Owns the #bg element: shows an image or a looping video with fit/blur/dim. */
export class Background {
  constructor(el) {
    this.el = el;
    this.img = document.createElement('div');
    this.img.className = 'bg-img';
    this.video = document.createElement('video');
    Object.assign(this.video, { muted: true, loop: true, playsInline: true, autoplay: true });
    this.el.append(this.img, this.video);
    this.url = null;        // object URL of the stored file
    this.isVideo = false;
    this.blob = null;
  }

  /** Use a File/Blob (stored for next time unless store = false). */
  async setFile(blob, store = true) {
    if (!/^(image|video)\//.test(blob.type)) throw new Error('That file is not an image or video');
    if (store) await saveBackgroundFile(blob);
    this.blob = blob;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob);
    this.isVideo = blob.type.startsWith('video/');
  }

  async clearFile() {
    await clearBackgroundFile().catch(() => {});
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null; this.blob = null; this.isVideo = false;
  }

  /** Has something to show? (Offline app: only stored files; an old bgUrl setting is ignored.) */
  hasSource() { return !!this.url; }

  apply(sc) {
    const on = sc.background === 'image';
    this.el.style.display = on ? 'block' : 'none';
    if (!on) { this.video.pause(); return; }
    const src = this.url;
    const video = this.isVideo;
    const fit = sc.bgFit;
    const filter = `blur(${sc.bgBlur}px) brightness(${1 - sc.bgDim})`;
    // Blur pulls in the transparent edge, so overscan slightly when blurred.
    const transform = sc.bgBlur > 0 ? `scale(${1 + sc.bgBlur / 200 + 0.02})` : '';

    this.img.style.display = video ? 'none' : 'block';
    this.video.style.display = video ? 'block' : 'none';
    if (video) {
      if (this.video.src !== src) this.video.src = src;
      this.video.play().catch(() => {});
      Object.assign(this.video.style, {
        objectFit: { cover: 'cover', contain: 'contain', stretch: 'fill', center: 'none', tile: 'cover' }[fit],
        filter, transform,
      });
    } else {
      this.video.pause();
      Object.assign(this.img.style, {
        backgroundImage: src ? `url("${src.replace(/"/g, '%22')}")` : 'none',
        backgroundSize: { cover: 'cover', contain: 'contain', stretch: '100% 100%', center: 'auto', tile: 'auto' }[fit],
        backgroundRepeat: fit === 'tile' ? 'repeat' : 'no-repeat',
        backgroundPosition: 'center',
        backgroundColor: sc.bgColor,
        filter, transform,
      });
    }
    this.el.style.backgroundColor = sc.bgColor;   // shows around "fit"/"center" images
  }
}
