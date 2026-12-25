/**
 * Decides when someone has started and finished talking, from raw mic audio
 * (16kHz s16le mono). No SDK or timers, so it runs in tests.
 */

const BYTES_PER_MS = 32;
const MIN_LEVEL = 250; // RMS below this is never speech
const OVER_NOISE = 3; // speech must be this much louder than the background
const MIN_SPEECH_MS = 250; // ignores clicks and bumps
const END_SILENCE_MS = 1500;
const PRE_ROLL_MS = 500; // kept from before speech starts, so the first word isn't cut

function level(pcm) {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const n = pcm.byteLength >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += view.getInt16(i * 2, true) ** 2;
  return n ? Math.sqrt(sum / n) : 0;
}

export function createEars({ quietMs = 10_000 } = {}) {
  let chunks = [];
  let noise = MIN_LEVEL / OVER_NOISE;
  let speechMs = 0;
  let silenceMs = 0;
  let waitedMs = 0;

  let held = false;
  let loud = false;

  const heardSpeech = () => speechMs >= MIN_SPEECH_MS;

  return {
    heardSpeech,
    /** Whether the last audio was loud enough to be speech. */
    loud: () => loud,
    audio: () => chunks,
    /** While held, no pause ends it. */
    hold: (on) => {
      held = on;
      silenceMs = waitedMs = 0;
    },
    held: () => held,
    /** @returns "done" after an utterance, "quiet" if nobody spoke, otherwise null */
    hear(pcm) {
      const ms = pcm.byteLength / BYTES_PER_MS;
      const rms = level(pcm);
      loud = rms > Math.max(MIN_LEVEL, noise * OVER_NOISE);
      // Drop to a quieter background at once; creep up so steady noise stops counting as speech
      noise = rms < noise ? rms : noise + (rms - noise) * Math.min(1, ms / 5000);
      chunks.push(pcm);

      if (loud) {
        speechMs += ms;
        silenceMs = 0;
        return null;
      }
      if (held) return null;
      silenceMs += ms;
      if (heardSpeech()) return silenceMs >= END_SILENCE_MS ? "done" : null;

      waitedMs += ms;
      if (silenceMs >= PRE_ROLL_MS) {
        speechMs = 0;
        let kept = chunks.reduce((n, c) => n + c.byteLength, 0) / BYTES_PER_MS;
        while (chunks.length > 1 && kept - chunks[0].byteLength / BYTES_PER_MS >= PRE_ROLL_MS) {
          kept -= chunks.shift().byteLength / BYTES_PER_MS;
        }
      }
      return waitedMs >= quietMs ? "quiet" : null;
    },
  };
}
