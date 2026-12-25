/**
 * Watches that motion readings keep coming. They can dry up while the glasses
 * still say they're on, and then looking up does nothing. No SDK or timers, so
 * it runs in tests.
 */

const STALL_MS = 5000; // they come about twice a second
const MAX_WAIT_MS = 5 * 60_000; // between restarts that don't help
const HELPED_MS = 3000; // back this soon after a restart, the restart probably did it

export function createFlow(now = Date.now()) {
  let readAt = now;
  let tickAt = now;
  let frozenMs = 0; // longest the app itself was paused
  let tries = 0;
  let triedAt = 0;
  return {
    /** A reading came in. @returns the stall it ended, if there was one */
    read(at = Date.now()) {
      const ms = at - readAt;
      const stall = ms >= STALL_MS ? { ms, tries, helped: tries > 0 && at - triedAt <= HELPED_MS, frozenMs: Math.max(frozenMs, at - tickAt) } : null;
      readAt = at;
      tries = frozenMs = 0;
      return stall;
    },
    /** Call every second. @returns whether to restart the readings now */
    stuck(at = Date.now()) {
      const paused = at - tickAt;
      frozenMs = Math.max(frozenMs, paused);
      tickAt = at;
      if (paused >= STALL_MS) return false; // the app was paused, not the readings; give them a moment
      if (at - readAt < STALL_MS || (tries && at - triedAt < Math.min(MAX_WAIT_MS, STALL_MS * 2 ** tries))) return false;
      tries++;
      triedAt = at;
      return true;
    },
  };
}
