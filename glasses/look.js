/**
 * Notices a head lift from raw motion samples.
 *
 * The axes are undocumented. From real wear, samples are gravity in g: x grows
 * as the head tips up (about -0.4 at a desk, +0.5 looking up, -0.75 looking
 * down at a phone). A lift has to rise from the resting tilt and end above
 * level, so coming back up from a phone doesn't count.
 */

const RISE = 15; // degrees above the resting tilt
const ABOVE_LEVEL = 10;
const BACK = 8;
const NEW_REST_MS = 20_000; // held this long, it's a new posture, not a glance

export function createLook() {
  let rest = null;
  let hits = 0;
  let upSince = 0;
  return (x, y, z, now = Date.now()) => {
    const tilt = (Math.atan2(x, Math.hypot(y, z)) * 180) / Math.PI;
    if (!Number.isFinite(tilt)) return false;
    rest ??= tilt;
    const rise = tilt - rest;
    if (upSince) {
      const settled = now - upSince > NEW_REST_MS;
      if (settled) rest = tilt;
      if (settled || rise < BACK) upSince = hits = 0;
      return false;
    }
    if (rise < RISE || tilt < ABOVE_LEVEL) {
      hits = 0;
      rest += rise * 0.1; // follow changes in posture, up or down
      return false;
    }
    if (++hits < 2) return false;
    upSince = now;
    return { swing: Math.round(rise), rest: [Math.round(rest)], at: [x, y, z].map((n) => +n.toFixed(3)) };
  };
}
