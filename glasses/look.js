/**
 * Notices a head lift from raw motion samples.
 *
 * The axes are undocumented. From real wear, samples are gravity in g: x grows
 * as the head tips up (about -0.4 at a desk, +0.5 looking up, -0.75 looking
 * down at a phone), y is sideways lean (under 0.3 when worn) and z is what's
 * left. A lift has to rise from the resting tilt and end above level, so coming
 * back up from a phone doesn't count. Real lifts rose 46 degrees or more;
 * accidental ones 16 to 19.
 */

const RISE = 25; // degrees above the resting tilt
const ABOVE_LEVEL = 15;
const BACK = 8;
const SIDEWAYS = 0.5; // leaning further than this, they're in a hand or on their side
const UPSIDE_DOWN = -0.3;
const FOLLOW_MS = 1500; // how fast the resting tilt follows a change in posture, up or down
const PAUSED_MS = 3000; // readings stop while a head is still, so the first one back may already be mid-lift
const NEW_REST_MS = 20_000; // held this long, it's a new posture, not a glance

export function createLook() {
  let rest = null;
  let hits = 0;
  let upSince = 0;
  let readAt = 0;
  /** @returns the lift once it's certain, "maybe" on its first sample, otherwise false */
  return (x, y, z, now = Date.now()) => {
    const g = Math.hypot(x, y, z);
    const gap = now - readAt;
    readAt = now;
    const tilt = (Math.atan2(x, Math.hypot(y, z)) * 180) / Math.PI;
    if (!Number.isFinite(tilt)) return false;
    if (Math.abs(y) > SIDEWAYS * g || z < UPSIDE_DOWN * g) {
      hits = 0;
      return false;
    }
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
      if (gap < PAUSED_MS) rest += rise * Math.min(1, gap / FOLLOW_MS);
      return false;
    }
    if (++hits < 2) return "maybe";
    upSince = now;
    return { swing: Math.round(rise), rest: [Math.round(rest)], at: [x, y, z].map((n) => +n.toFixed(3)) };
  };
}
