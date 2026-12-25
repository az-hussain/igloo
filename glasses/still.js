/**
 * Notices glasses nobody may be wearing. They don't reliably say so unless
 * they're in the case, but a table stays still far longer than a head does.
 * Only used to decide whether a warning needs a text as well.
 */

const MOVED = 0.03; // g; a real head drifts past this within seconds
const STILL_MS = 30 * 60_000; // someone sitting quietly can go many minutes without moving that much

export function createStill() {
  let from = null;
  let since = 0;
  let readAt = 0;
  return {
    read(x, y, z, now = Date.now()) {
      const moved = !from || Math.max(Math.abs(x - from[0]), Math.abs(y - from[1]), Math.abs(z - from[2])) > MOVED;
      readAt = now;
      if (!moved) return;
      from = [x, y, z];
      since = now;
    },
    /** A tap means someone's there. */
    touched: (now = Date.now()) => (since = readAt = now),
    putDown: () => readAt - since >= STILL_MS, // only as long as we've actually watched
  };
}
