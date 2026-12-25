/**
 * Whose voice the Even app says each bit of mic audio was: "self", "other" or
 * "unknown". Only counted for now, to see whether it can be trusted to leave
 * out people nearby. Counts only; no sound or words.
 */

const ROLES = ["self", "other", "unknown"];
const MAX_DIRECTIONS = 12;

export function createTally() {
  const voices = {};
  const directions = {};
  return {
    add(ms, loud, role, direction) {
      const who = ROLES.includes(role) ? role : "unknown";
      const v = (voices[who] ??= { ms: 0, loudMs: 0 });
      v.ms += ms;
      if (!loud) return;
      v.loudMs += ms;
      const way = `${who} ${Number.isInteger(direction) ? direction : "none"}`;
      directions[way] = (directions[way] || 0) + ms;
    },
    /** @returns milliseconds per voice, and the commonest directions of the loud parts */
    counts() {
      const round = (o) => Object.fromEntries(Object.entries(o).map(([k, ms]) => [k, Math.round(ms)]));
      return {
        voices: Object.fromEntries(Object.entries(voices).map(([who, v]) => [who, round(v)])),
        directions: round(Object.fromEntries(Object.entries(directions).sort((a, b) => b[1] - a[1]).slice(0, MAX_DIRECTIONS))),
      };
    },
  };
}
