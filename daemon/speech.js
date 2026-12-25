/**
 * Speech to text with whisper.cpp, on this Mac. The model stays loaded in a
 * whisper-server of our own, so nobody waits for it to load. If that server is
 * down, whisper-cli does the job and the server is started again.
 */

import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TIMEOUT_MS = 30_000;
const RETRY_MS = 60_000; // between tries at a server that won't stay up
const HINT_CHARS = 500; // whisper only reads about 220 tokens of it

// Ends the server when our end of the pipe closes, so it never outlives us, even after a crash
const LEASH = '"$@" </dev/null & p=$!; read -r _; kill $p';

export function pcmToWav(pcm, rate = 16000) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const NAME = /\p{Lu}[\p{L}\p{N}'’]+(?: \p{Lu}[\p{L}\p{N}'’]+)*/gu;

/**
 * The names in some titles, so they're spelled right. Names only, in a sentence:
 * given whole titles, whisper starts swapping their words for the ones spoken.
 */
export function hintFrom(titles) {
  let list = "";
  for (const name of new Set(titles.flatMap((t) => String(t).match(NAME) ?? []))) {
    if (list.length + name.length + 2 <= HINT_CHARS) list += (list ? ", " : "") + name;
  }
  return list && `Hey Atlas, this is about ${list}.`;
}

/** Given no speech, whisper writes [BLANK_AUDIO], (wind), "." or "you", or reads the hint back. */
export function tidyHeard(raw, hint = "") {
  const text = raw.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const bare = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const echoed = bare(text).split(" ").length > 6 && bare(hint).includes(bare(text));
  return echoed || ["", "you"].includes(bare(text)) ? "" : text;
}

function runCli(command, model, wav, hint) {
  return new Promise((ok, fail) => {
    const dir = mkdtempSync(join(tmpdir(), "glasses-"));
    const file = join(dir, "say.wav");
    const done = (fn, v) => {
      rmSync(dir, { recursive: true, force: true });
      fn(v);
    };
    writeFileSync(file, wav);
    const child = spawn(command, ["-m", model, "-f", file, "-nt", "-np", ...(hint ? ["--prompt", hint] : [])], {
      stdio: ["ignore", "pipe", "pipe"], timeout: TIMEOUT_MS,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => done(fail, e));
    child.on("close", (code) => (code === 0 ? done(ok, out) : done(fail, new Error(err.trim().slice(-200) || `exit ${code}`))));
  });
}

const freePort = () =>
  new Promise((ok, fail) => {
    const s = createServer().once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

export function createSpeech({ model, log = () => {}, command = "whisper-cli", serverCommand = "whisper-server" }) {
  let server = null; // { child, port, ready }
  let triedAt = 0;

  async function start() {
    if (server || Date.now() - triedAt < RETRY_MS) return;
    triedAt = Date.now();
    const port = await freePort();
    const child = spawn("/bin/sh", ["-c", LEASH, "sh", serverCommand, "-m", model, "--host", "127.0.0.1", "--port", String(port), "-nt"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.on("error", () => {});
    child.unref();
    child.stdin.unref?.();
    child.on("error", (e) => log(`SPEECH SERVER ERROR: ${e.message}`));
    const mine = (server = { child, port, ready: false });
    while (server === mine && Date.now() - triedAt < RETRY_MS) {
      mine.ready = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
      if (mine.ready) return log("SPEECH: model loaded");
      await new Promise((r) => setTimeout(r, 200));
    }
    if (server !== mine) return;
    stop();
    throw new Error("didn't start");
  }

  function stop() {
    server?.child.stdin.end();
    server = null;
  }

  async function askServer(wav, hint) {
    const form = new FormData();
    form.set("file", new Blob([wav], { type: "audio/wav" }), "say.wav");
    form.set("response_format", "json");
    if (hint) form.set("prompt", hint);
    const res = await fetch(`http://127.0.0.1:${server.port}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const data = await res.json();
    if (!res.ok || typeof data.text !== "string") throw new Error(data.error || `HTTP ${res.status}`);
    return data.text;
  }

  return {
    start,
    stop,
    /** @returns what was said, or "" */
    async transcribe(pcm, hint = "") {
      const wav = pcmToWav(pcm);
      if (server?.ready) {
        try {
          return tidyHeard(await askServer(wav, hint), hint);
        } catch (e) {
          log(`SPEECH SERVER ERROR: ${e.message}; using ${command} this time`);
          stop();
        }
      }
      start().catch((e) => log(`SPEECH SERVER ERROR: ${e.message}`));
      return tidyHeard(await runCli(command, model, wav, hint), hint);
    },
  };
}
