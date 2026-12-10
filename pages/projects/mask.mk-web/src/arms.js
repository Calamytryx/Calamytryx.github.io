// Body-pose landmarks -> Minecraft arm rotations.
//
// The arm block's inner face (towards the body when hanging) is the palm. The hand's
// knuckle line (index minus pinky) gives which way the block's front should face:
// palm towards the body -> knuckles forward -> front faces forward (the rest pose);
// palm towards the camera -> knuckles point sideways -> inner face turns to the front.
//
// With elbows: the upper arm points shoulder -> elbow and the forearm bends at a hinge.
// When the arm is fairly straight the whole arm turns with the hand; as the elbow bends,
// the bend decides the upper arm's turn and the hand only twists the forearm.
// Without elbows: the rigid arm points at the wrist (or elbow) and turns with the hand.
import * as THREE from 'three';

// MediaPipe pose landmark indices (subject's own left/right).
const IDX = {
  left:  { shoulder: 11, elbow: 13, wrist: 15, pinky: 17, index: 19, thumb: 21 },
  right: { shoulder: 12, elbow: 14, wrist: 16, pinky: 18, index: 20, thumb: 22 },
};
const DOWN = new THREE.Vector3(0, -1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);   // front of the arm block / knuckle line of a resting hand
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const S = new THREE.Vector3(), E = new THREE.Vector3(), W = new THREE.Vector3();
const _u = new THREE.Vector3(), _f = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _h = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _qU = new THREE.Quaternion(), _qE = new THREE.Quaternion(), _qT = new THREE.Quaternion(), _qW = new THREE.Quaternion();

/** Signed angle from a to b around axis (a and b unit, perpendicular to axis). */
const signedAngle = (a, b, axis) => Math.atan2(_c.crossVectors(a, b).dot(axis), a.dot(b));
const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/** v with its component along unit axis removed, normalised; false if too small. */
const perpTo = (v, axis, out) => { out.copy(v).addScaledVector(axis, -v.dot(axis)); const l = out.length(); if (l < 1e-4) return false; out.divideScalar(l); return true; };

export class ArmFilter {
  constructor() {
    // q: upper-arm rotation in avatar (root) space; qe: elbow rotation relative to the upper arm;
    // w: 0 = idle pose, 1 = fully tracked; hand: last seen knuckle direction (avatar space).
    const arm = () => ({
      q: new THREE.Quaternion(), qe: new THREE.Quaternion(), w: 0, seen: false,
      bendDir: new THREE.Vector3(0, 0, 1), hand: new THREE.Vector3(0, 0, 1), handSeen: false,
    });
    this.arms = { left: arm(), right: arm() };
  }

  reset() {
    for (const a of Object.values(this.arms)) {
      a.w = 0; a.seen = false; a.q.identity(); a.qe.identity(); a.bendDir.set(0, 0, 1); a.hand.set(0, 0, 1); a.handSeen = false;
    }
  }

  /** image: normalised landmarks (for visibility), world: 3D landmarks in metres. */
  update(image, world, settings, dt) {
    const s = settings.arms, mirror = settings.tracking.mirror, elbows = settings.model.elbows;
    const alpha = 1 - Math.pow(Math.min(0.97, s.smoothing), dt * 60 * 0.5 + 1e-4);
    const offsetDeg = THREE.MathUtils.degToRad(s.twistOffset || 0);
    // MediaPipe world space: x right (in the image), y down, z away from camera.
    // Avatar space: y up, z towards the camera. Mirroring flips x and swaps sides.
    // Arm reach uses damped depth (it's the noisiest axis); hand rotation uses true depth.
    const vec = (lm, out, depth = s.depth) => out.set(lm.x * (mirror ? -1 : 1), -lm.y, -lm.z * depth);
    const vis = (i) => image?.[i]?.visibility ?? 0;
    const inFrame = (i) => { const p = image?.[i]; return p && p.x > -0.05 && p.x < 1.05 && p.y > -0.05 && p.y < 1.05; };

    for (const side of ['left', 'right']) {
      const arm = this.arms[side];
      const offset = side === 'left' ? offsetDeg : -offsetDeg;   // mirrored, so one setting fixes both hands
      const src = IDX[mirror ? (side === 'left' ? 'right' : 'left') : side];
      const needEnd = elbows ? src.wrist : (s.aim === 'elbow' ? src.elbow : src.wrist);
      arm.seen = !!(world && image && s.enabled &&
        Math.min(vis(src.shoulder), vis(src.elbow), vis(needEnd)) >= s.minVisibility && inFrame(needEnd));

      if (arm.seen) {
        vec(world[src.shoulder], S); vec(world[src.elbow], E); vec(world[src.wrist], W);
        // Hand direction: the hand points are less certain than the wrist, so accept a lower
        // visibility, and keep the last direction while they drop out.
        if (Math.min(vis(src.index), vis(src.pinky)) >= Math.min(s.minVisibility, 0.4)) {
          vec(world[src.index], _a, 1).sub(vec(world[src.pinky], _b, 1));
          if (_a.lengthSq() > 1e-8) { arm.hand.copy(_a.normalize()); arm.handSeen = true; }
        }
        const useHand = s.handTwist && arm.handSeen;

        if (elbows) {
          _u.subVectors(E, S); _f.subVectors(W, E);
          if (_u.lengthSq() < 1e-6 || _f.lengthSq() < 1e-6) continue;
          _u.normalize(); _f.normalize();
          // Upper arm's front: the bend direction when the elbow is bent, the hand's when straight.
          _z.copy(_f).addScaledVector(_u, -_f.dot(_u));
          const bentness = smoothstep(0.15, 0.5, _z.length());
          const haveBend = _z.lengthSq() > 1e-6 && _z.normalize();
          const haveHand = useHand && perpTo(arm.hand, _u, _h);
          if (haveHand) _h.applyAxisAngle(_u, -offset);
          if (haveBend && haveHand) {
            _a.copy(_h).multiplyScalar(1 - bentness).addScaledVector(_z, bentness);
            if (_a.lengthSq() > 0.01) _z.copy(_a.normalize()); else if (bentness < 0.5) _z.copy(_h);
          } else if (haveHand) _z.copy(_h);
          else if (!haveBend || bentness < 1) {
            // No hand and arm nearly straight: keep the previous turn.
            if (!perpTo(arm.bendDir, _u, _z) && !perpTo(FORWARD, _u, _z)) _z.set(1, 0, 0);
          }
          arm.bendDir.copy(_z);
          // Upper arm frame: local -Y along the arm, local +Z (the arm's front) as chosen above.
          _y.copy(_u).negate();
          _x.crossVectors(_y, _z).normalize();
          _z.crossVectors(_x, _y);
          _qU.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
          // Elbow: aim the forearm at the wrist from inside the upper arm's frame. When the
          // upper arm's front follows the bend this is a pure hinge; while it's blending
          // towards the hand it may lean slightly sideways so the forearm still hits the wrist.
          _b.copy(_f).applyQuaternion(_qW.copy(_qU).invert());
          _qE.setFromUnitVectors(DOWN, _b);
          // Remaining hand turn twists the forearm around its own length.
          _qW.copy(_qU).multiply(_qE);
          if (useHand && perpTo(arm.hand, _f, _a)) {
            _a.applyAxisAngle(_f, -offset);
            if (perpTo(_b.copy(FORWARD).applyQuaternion(_qW), _f, _b)) {
              _qT.setFromAxisAngle(Y_AXIS, -signedAngle(_b, _a, _f) * s.twistAmount);   // local +Y points back up the forearm
              _qE.multiply(_qT);
            }
          }
        } else {
          _f.subVectors(s.aim === 'elbow' ? E : W, S);
          if (_f.lengthSq() < 1e-6) continue;
          _f.normalize();
          _qU.setFromUnitVectors(DOWN, _f);
          if (useHand && perpTo(arm.hand, _f, _a)) {
            _a.applyAxisAngle(_f, -offset);
            if (perpTo(_b.copy(FORWARD).applyQuaternion(_qU), _f, _b)) {
              _qT.setFromAxisAngle(_f, signedAngle(_b, _a, _f) * s.twistAmount);
              _qU.premultiply(_qT);
            }
          }
          _qE.identity();
        }

        if (arm.w < 0.01) { arm.q.copy(_qU); arm.qe.copy(_qE); }   // first sight: no swing-in from an old pose
        arm.q.slerp(_qU, alpha);
        arm.qe.slerp(_qE, alpha);
      } else {
        arm.handSeen = false;
      }
      // Fade between idle and tracked so arms entering/leaving the frame don't pop.
      const target = arm.seen ? 1 : 0;
      arm.w += (target - arm.w) * Math.min(1, dt * (arm.seen ? 8 : 3));
    }
    return this.arms;
  }
}
