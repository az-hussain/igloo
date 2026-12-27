/**
 * Notes when motion readings stop for a while. They often do, and come back by
 * themselves; it looks like the glasses pause them while a head is still.
 * Switching them off and on doesn't bring them back. No SDK or timers, so it
 * runs in tests.
 */

const STALL_MS = 5000; // they come about twice a second

export function createFlow(now = Date.now()) {
  let readAt = now;
  let tickAt = now;
  let frozenMs = 0; // longest the app itself was paused
  return {
    /** Call every second. */
    tick(at = Date.now()) {
      frozenMs = Math.max(frozenMs, at - tickAt);
      tickAt = at;
    },
    /** A reading came in. @returns the stall it ended, if there was one */
    read(at = Date.now()) {
      const ms = at - readAt;
      const stall = ms >= STALL_MS ? { ms, frozenMs: Math.max(frozenMs, at - tickAt) } : null;
      readAt = at;
      frozenMs = 0;
      return stall;
    },
  };
}
