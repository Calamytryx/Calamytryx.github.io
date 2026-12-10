// Renderer, camera, background, floor and the configurable light rig.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const CAMERA_PRESETS = {
  head:  { pos: [0, 28, 40],  target: [0, 28, 0] },
  upper: { pos: [0, 23, 62],  target: [0, 21, 0] },
  full:  { pos: [0, 18, 100], target: [0, 16, 0] },
};

export class Stage {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 0.5, 1000);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;

    this.ambient = new THREE.AmbientLight('#ffffff', 0.5);
    this.hemi = new THREE.HemisphereLight('#cfe3ff', '#3b2f2a', 0.6);
    this.scene.add(this.ambient, this.hemi);

    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.ShadowMaterial({ opacity: 0.35 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);

    this.lightObjs = [];
    this.helpers = new THREE.Group();
    this.scene.add(this.helpers);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** scale: 0.25..1 of the display's pixel density (capped at 2x). */
  setRenderScale(scale) {
    const ratio = Math.min(window.devicePixelRatio, 2) * scale;
    if (ratio !== this.renderer.getPixelRatio()) this.renderer.setPixelRatio(ratio);
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setCamera(view) {
    this.camera.position.fromArray(view.pos);
    this.controls.target.fromArray(view.target);
    this.controls.update();
  }

  getCamera() {
    return { pos: this.camera.position.toArray().map((v) => +v.toFixed(2)), target: this.controls.target.toArray().map((v) => +v.toFixed(2)) };
  }

  applyScene(s) {
    const sc = s.scene;
    // 'image': the page draws the picture behind a transparent canvas.
    if (sc.background === 'transparent' || sc.background === 'image') { this.scene.background = null; this.renderer.setClearColor(0x000000, 0); }
    else this.scene.background = new THREE.Color(sc.background === 'green' ? '#00ff00' : sc.bgColor);
    this.floor.visible = sc.floor;
    this.controls.enabled = !sc.lockCamera;
    if (this.camera.fov !== sc.fov) { this.camera.fov = sc.fov; this.camera.updateProjectionMatrix(); }
  }

  applyLighting(s) {
    const L = s.lighting;
    this.renderer.toneMappingExposure = L.exposure;
    this.ambient.color.set(L.ambientColor); this.ambient.intensity = L.ambientIntensity;
    this.hemi.color.set(L.skyColor); this.hemi.groundColor.set(L.groundColor); this.hemi.intensity = L.hemiIntensity;

    // Rebuild light objects only when the count/type changes; otherwise update in place.
    const sig = L.lights.map((l) => l.type).join(',');
    if (sig !== this._sig) {
      for (const o of this.lightObjs) { this.scene.remove(o.light); if (o.light.target) this.scene.remove(o.light.target); o.light.dispose?.(); }
      this.helpers.clear();
      this.lightObjs = L.lights.map((cfg) => {
        const light = cfg.type === 'point' ? new THREE.PointLight() : new THREE.DirectionalLight();
        if (cfg.type === 'point') light.decay = 0;
        else { light.target.position.set(0, 18, 0); this.scene.add(light.target); }
        light.shadow.mapSize.set(2048, 2048);
        light.shadow.bias = -0.0004;
        light.shadow.normalBias = 0.05;
        if (light.isDirectionalLight) { Object.assign(light.shadow.camera, { left: -30, right: 30, top: 40, bottom: -10, near: 1, far: 300 }); light.shadow.camera.updateProjectionMatrix(); }
        const gizmo = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
        this.helpers.add(gizmo);
        this.scene.add(light);
        return { light, gizmo };
      });
      this._sig = sig;
    }
    L.lights.forEach((cfg, i) => {
      const { light, gizmo } = this.lightObjs[i];
      light.color.set(cfg.color);
      light.intensity = cfg.enabled === false ? 0 : cfg.intensity;
      light.position.set(cfg.x, cfg.y, cfg.z);
      light.castShadow = L.shadows && !!cfg.castShadow;
      // How dark shadows get. Full strength turns the dips in the 3D outer layer (e.g. between
      // strands of hair) nearly black; a bit lighter keeps the depth without that.
      light.shadow.intensity = L.shadowStrength ?? 0.55;
      const size = s.perf.shadowSize;
      if (light.shadow.mapSize.x !== size) {
        light.shadow.mapSize.set(size, size);
        light.shadow.map?.dispose();
        light.shadow.map = null;   // re-created at the new size on the next render
      }
      if (light.isPointLight) light.distance = cfg.range || 0;
      gizmo.position.copy(light.position);
      gizmo.material.color.set(cfg.color);
    });
    this.helpers.visible = L.showHelpers;
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
