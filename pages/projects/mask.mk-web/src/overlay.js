// Draws the face-tracking result on top of the webcam preview.
import { FaceLandmarker } from '@mediapipe/tasks-vision';

const F = FaceLandmarker;
const FEATURES = [
  F.FACE_LANDMARKS_FACE_OVAL, F.FACE_LANDMARKS_LIPS,
  F.FACE_LANDMARKS_LEFT_EYE, F.FACE_LANDMARKS_RIGHT_EYE,
  F.FACE_LANDMARKS_LEFT_EYEBROW, F.FACE_LANDMARKS_RIGHT_EYEBROW,
];
const IRISES = [F.FACE_LANDMARKS_LEFT_IRIS, F.FACE_LANDMARKS_RIGHT_IRIS];
// Every landmark on the face outline, lips, eyes, brows and irises (each once).
const OUTLINE_POINTS = [...new Set([...FEATURES, ...IRISES].flatMap((c) => c.flatMap(({ start, end }) => [start, end])))];

function dots(ctx, lm, indices, w, h, r) {
  ctx.beginPath();
  for (const i of indices) {
    const p = lm[i];
    if (!p) continue;
    ctx.moveTo(p.x * w + r, p.y * h);
    ctx.arc(p.x * w, p.y * h, r, 0, Math.PI * 2);
  }
  ctx.fill();
}

function lines(ctx, lm, conns, w, h) {
  ctx.beginPath();
  for (const { start, end } of conns) {
    const a = lm[start], b = lm[end];
    if (!a || !b) continue;
    ctx.moveTo(a.x * w, a.y * h);
    ctx.lineTo(b.x * w, b.y * h);
  }
  ctx.stroke();
}

// Upper-body skeleton: shoulders, arms, hands, and down to the hips.
const BODY = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [15, 17], [15, 19], [15, 21], [17, 19],
  [16, 18], [16, 20], [16, 22], [18, 20], [11, 23], [12, 24], [23, 24]];

/** Draw the tracked arms. arms: ArmFilter.arms (which sides are tracked), mirror: swap colours. */
export function drawBody(canvas, landmarks, { minVisibility, arms, mirror }) {
  if (!landmarks || !canvas.width) return;
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
  const lw = Math.max(1, w / 320);
  const ok = (i) => (landmarks[i]?.visibility ?? 0) >= minVisibility;
  // Subject-left joints (odd indices) drive the avatar's left arm unless mirrored.
  const tracked = (i) => { const subjLeft = i % 2 === 1; const side = subjLeft !== mirror ? 'left' : 'right'; return arms?.[side]?.seen; };
  ctx.lineCap = 'round';
  for (const [a, b] of BODY) {
    if (!ok(a) || !ok(b)) continue;
    const isArm = a >= 13 || b >= 13 ? a < 23 && b < 23 : false;
    ctx.strokeStyle = isArm ? (tracked(a) ? 'rgba(120,170,255,0.95)' : 'rgba(160,160,170,0.6)') : 'rgba(200,200,210,0.5)';
    ctx.lineWidth = lw * (isArm ? 3 : 2);
    ctx.beginPath();
    ctx.moveTo(landmarks[a].x * w, landmarks[a].y * h);
    ctx.lineTo(landmarks[b].x * w, landmarks[b].y * h);
    ctx.stroke();
  }
  ctx.fillStyle = '#ffffff';
  for (const i of [11, 12, 13, 14, 15, 16]) {
    if (!ok(i)) continue;
    ctx.beginPath(); ctx.arc(landmarks[i].x * w, landmarks[i].y * h, lw * 3, 0, Math.PI * 2); ctx.fill();
  }
}

/**
 * style: 'mesh' | 'contours' | 'points' | 'off'
 * lost: draw the last known face as an orange "ghost" (pose is being held).
 */
/** frame: the canvas holding the exact webcam frame that was tracked; it's drawn first, then the outline. */
export function drawOverlay(canvas, frame, landmarks, { style, lost }) {
  const w = frame?.width, h = frame?.height;
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  ctx.drawImage(frame, 0, 0, w, h);
  if (!landmarks || style === 'off') return;

  const lw = Math.max(1, w / 320);
  const main = lost ? 'rgba(255,170,80,0.85)' : 'rgba(127,212,196,0.95)';
  const faint = lost ? 'rgba(255,170,80,0.25)' : 'rgba(127,212,196,0.3)';
  ctx.lineJoin = ctx.lineCap = 'round';
  if (lost) ctx.setLineDash([6 * lw, 5 * lw]);

  if (style === 'points') {
    ctx.fillStyle = main;
    for (const p of landmarks) ctx.fillRect(p.x * w - lw / 2, p.y * h - lw / 2, lw * 1.2, lw * 1.2);
  } else if (style === 'contours') {
    // White dots along the outline (orange while the face is lost and the pose is held).
    ctx.fillStyle = lost ? 'rgba(255,170,80,0.9)' : 'rgba(255,255,255,0.95)';
    dots(ctx, landmarks, OUTLINE_POINTS, w, h, lw * 1.1);
  } else {
    ctx.strokeStyle = faint; ctx.lineWidth = lw * 0.6; lines(ctx, landmarks, F.FACE_LANDMARKS_TESSELATION, w, h);
    ctx.strokeStyle = main; ctx.lineWidth = lw * 1.6;
    for (const c of FEATURES) lines(ctx, landmarks, c, w, h);
    ctx.strokeStyle = lost ? main : '#c9a66b';
    for (const c of IRISES) lines(ctx, landmarks, c, w, h);
  }

  // Head direction: from the middle of the face out through the nose tip.
  const nose = landmarks[1], l = landmarks[234], r = landmarks[454];
  if (nose && l && r) {
    const cx = (l.x + r.x) / 2, cy = (l.y + r.y) / 2;
    const dx = (nose.x - cx) * 3, dy = (nose.y - cy) * 3;
    ctx.setLineDash([]);
    ctx.strokeStyle = lost ? main : '#d4685a';
    ctx.lineWidth = lw * 2.5;
    ctx.beginPath();
    ctx.moveTo(nose.x * w, nose.y * h);
    ctx.lineTo((nose.x + dx) * w, (nose.y + dy) * h);
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath(); ctx.arc((nose.x + dx) * w, (nose.y + dy) * h, lw * 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.setLineDash([]);
}
