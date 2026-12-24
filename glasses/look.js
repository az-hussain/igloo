/**
 * Notices a head lift from raw motion samples. The units and axes are
 * undocumented, so this compares each sample with the wearer's own resting
 * position: a swing of about 15 degrees that holds for two samples counts.
 */

const SWING = 0.26;
const BACK = 0.15;
const NEW_REST_MS = 20_000; // held this long, it's a new posture, not a glance

export function createLook() {
  let rest = null;
  let hits = 0;
  let upSince = 0;
  return (x, y, z, now = Date.now()) => {
    const v = [x, y, z];
    if (!v.every(Number.isFinite)) return false;
    if (!rest) return (rest = v), false;
    const size = Math.hypot(...rest) || 1;
    const swing = Math.hypot(x - rest[0], y - rest[1], z - rest[2]) / size;
    if (upSince) {
      if (now - upSince > NEW_REST_MS) rest = v;
      if (swing < BACK || now - upSince > NEW_REST_MS) upSince = hits = 0;
      return false;
    }
    if (swing <= SWING) {
      hits = 0;
      rest = rest.map((r, i) => r + (v[i] - r) * 0.1); // follow slow changes in posture
      return false;
    }
    if (++hits < 2) return false;
    upSince = now;
    return { swing: +swing.toFixed(2), rest: rest.map((n) => +n.toFixed(3)), at: v.map((n) => +n.toFixed(3)) };
  };
}
