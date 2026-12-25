/**
 * Notices glasses nobody is wearing. The glasses only report being taken off
 * when they go in the case, but a table stays still far longer than a head does.
 */

const MOVED = 0.03; // g; a real head drifts past this within seconds
const STILL_MS = 30 * 60_000; // someone sitting quietly can go many minutes without moving that much
const VERY_STILL_MS = 60 * 60_000;

export function createStill() {
  let from = null;
  let since = 0;
  let readAt = 0;
  return {
    /** @returns true if they moved */
    read(x, y, z, now = Date.now()) {
      const moved = !from || Math.max(Math.abs(x - from[0]), Math.abs(y - from[1]), Math.abs(z - from[2])) > MOVED;
      readAt = now;
      if (moved) {
        from = [x, y, z];
        since = now;
      }
      return moved;
    },
    /** A tap means someone's there. */
    touched: (now = Date.now()) => (since = readAt = now),
    /** How long between quick checks once they've been put down; 0 while they may be worn. */
    checkEvery() {
      const still = readAt - since; // only as long as we've actually watched
      if (still < STILL_MS) return 0;
      return still < VERY_STILL_MS ? 20_000 : 60_000;
    },
  };
}
