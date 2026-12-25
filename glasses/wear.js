/**
 * Whether the glasses are put away, from the status they report.
 *
 * Only the case counts. "Not worn" is often wrong: they've said it for hours
 * while on someone's face. The SDK fills in anything missing as false or 0, so
 * reports without a battery level are dropped.
 */

const SETTLE_MS = 10_000;

export function createWear() {
  let offSince = 0;
  let last = {};
  return {
    update({ connectType, batteryLevel, isWearing, isInCase, isCharging }, now = Date.now()) {
      if (connectType !== "connected" || !batteryLevel) return;
      last = { level: batteryLevel, worn: isWearing, inCase: isInCase, charging: isCharging };
      offSince = isInCase ? offSince || now : 0;
    },
    /** A tap means they're on, whatever was reported. */
    used: () => (offSince = 0),
    off: (now = Date.now()) => offSince > 0 && now - offSince >= SETTLE_MS,
    status: () => last,
  };
}
