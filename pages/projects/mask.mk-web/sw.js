// Offline cache: everything is fetched once, then served from the device.
const CACHE = 'mask-mk-a2ce051fcb';
const FILES = ["./", "app.css", "assets/fonts/DepartureMono-Regular.woff2", "assets/fonts/Monocraft.woff2", "config.js", "icon-192.png", "icon-512.png", "index.html", "manifest.webmanifest", "models/face_landmarker.task", "models/pose_landmarker_lite.task", "src/arms.js", "src/audio.js", "src/background.js", "src/cloud.js", "src/default-skin.png", "src/editor.js", "src/facerig.js", "src/faces.js", "src/fonts/Monocraft-LICENSE.txt", "src/fonts/Monocraft.ttf", "src/main.js", "src/model.js", "src/nametag.js", "src/overlay.js", "src/pair.js", "src/phone-source.js", "src/phone.js", "src/poses.js", "src/relay.js", "src/scene.js", "src/settings.js", "src/skin.js", "src/studio.js", "src/sync.js", "src/tracking.js", "src/ui.js", "theme.css", "vendor/@mediapipe/tasks-vision/vision_bundle.mjs", "vendor/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js", "vendor/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm", "vendor/lil-gui/dist/lil-gui.esm.js", "vendor/lil-gui/dist/lil-gui.min.css", "vendor/three/build/three.core.js", "vendor/three/build/three.module.js", "vendor/three/examples/jsm/controls/OrbitControls.js"];
self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await Promise.all(FILES.map((f) => c.add(f).catch(() => {})));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.match(r, { ignoreSearch: true }).then((hit) => hit || fetch(r).catch(() => (r.mode === 'navigate' ? caches.match('./index.html') : Response.error()))));
});
