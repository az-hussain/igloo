/**
 * Whether the glasses are on someone's face, from the status they report.
 *
 * The SDK fills in anything missing as false or 0, so an incomplete report looks
 * like "not worn, 0%". Reports without a battery level are dropped, and "not
 * worn" only counts once the glasses have said they were worn. In the case
 * always counts.
 */

const SETTLE_MS = 10_000; // pushed up for a moment isn't taken off

export function createWear() {
  let everWorn = false;
  let offSince = 0;
  let last = {};
  return {
    update({ connectType, batteryLevel, isWearing, isInCase, isCharging }, now = Date.now()) {
      if (connectType !== "connected" || !batteryLevel) return;
      last = { level: batteryLevel, worn: isWearing, inCase: isInCase, charging: isCharging };
      if (isWearing) everWorn = true;
      const off = isInCase || (everWorn && !isWearing);
      offSince = off ? offSince || now : 0;
    },
    /** A tap means they're on, whatever was reported; wait to hear "worn" before believing "not worn" again. */
    used() {
      offSince = 0;
      everWorn = false;
    },
    off: (now = Date.now()) => offSince > 0 && now - offSince >= SETTLE_MS,
    status: () => last,
  };
}
