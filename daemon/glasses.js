/**
 * Glasses channel (Even G2).
 *
 * One HTTP server, two ways in, one piece of state:
 *   - "Hey Even":  OpenAI-style /v1/chat/completions (Even's Custom Agent)
 *   - Glasses app: /app/ (static), plus state/say/audio/select under /glasses/
 *
 * State is the screen currently on the lens. The agent replaces it with the
 * `show` MCP tool (mcp/glasses-server.js); the app long-polls and redraws.
 *
 * Binds to loopback only; a tunnel exposes it. Phone routes need `token`, the
 * screen-setting route needs `agentToken`. /app/ is public and holds no secrets.
 */

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import crypto from "node:crypto";

const REPLY_DEADLINE_MS = 45_000; // Even waits at least 15s; its real limit is undocumented, hang-ups are logged
const LONG_POLL_MS = 25_000;
const APP_ACTIVE_MS = 40_000; // app polled this recently => the lens will show late results
const MAX_JSON = 64 * 1024;
const MAX_AUDIO = 2 * 1024 * 1024; // ~65s of 16kHz s16le mono
const MAX_ITEMS = 50;
const NOTE_MAX = 110; // two footer lines on the lens
const GOODBYE = /^(ok(ay)?|alright|no)?\s*(that'?s (all|it)( for now)?|stop( listening)?|never ?mind|(thanks|thank you)( atlas)?|(good)?bye)$/;
const RECENT_TURN_MS = 2 * 60 * 60 * 1000;

export function loadGlassesConfig(home) {
  try {
    const c = JSON.parse(readFileSync(resolve(home, ".claude/glasses.json"), "utf8"));
    return c.enabled && c.token && c.agentToken && c.owner ? { port: 8790, ...c } : null;
  } catch {
    return null;
  }
}

/** Validate an agent-supplied screen. Throws with a message the agent can act on. */
export function normalizeScreen(raw) {
  const title = String(raw?.title ?? "").trim().slice(0, 60);
  const body = String(raw?.body ?? "").trim().slice(0, 900);
  const items = raw?.items ?? [];
  if (!Array.isArray(items)) throw new Error("items must be an array");
  if (items.length > MAX_ITEMS) throw new Error(`at most ${MAX_ITEMS} items`);
  if (!items.length && !body) throw new Error("a screen needs items or a body");
  const ids = new Set();
  const clean = items.map((it, i) => {
    const id = String(it?.id ?? i + 1);
    const text = String(it?.text ?? "").replace(/\s+/g, " ").trim();
    if (!text) throw new Error(`item ${i + 1} has no text`);
    if (ids.has(id)) throw new Error(`duplicate item id "${id}"`);
    ids.add(id);
    return typeof it.done === "boolean" ? { id, text, done: it.done } : { id, text };
  });
  return { id: crypto.randomUUID(), title, body, items: clean };
}

/** The same screen as plain text, for "Hey Even" answers and prompts. */
export function screenToText(s) {
  const lines = s.items.map(
    (it, i) => `${i + 1}. ${it.done === undefined ? "" : it.done ? "[x] " : "[ ] "}${it.text}`
  );
  return [s.title, s.body, ...lines].filter(Boolean).join("\n");
}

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

function transcribe(pcm, config) {
  return new Promise((ok, fail) => {
    const dir = mkdtempSync(join(tmpdir(), "glasses-"));
    const wav = join(dir, "say.wav");
    const done = (fn, v) => {
      rmSync(dir, { recursive: true, force: true });
      fn(v);
    };
    writeFileSync(wav, pcmToWav(pcm));
    const child = spawn(
      config.whisperCommand || "whisper-cli",
      ["-m", config.whisperModel, "-f", wav, "-nt", "-np"],
      { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => done(fail, e));
    child.on("close", (code) => {
      if (code !== 0) return done(fail, new Error(err.trim().slice(-200) || `exit ${code}`));
      // whisper emits markers such as [BLANK_AUDIO] or (wind) for non-speech
      done(ok, out.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim());
    });
  });
}

function readBody(req, limit) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        fail(Object.assign(new Error("body too large"), { status: 413 }));
        req.pause();
      } else chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks)));
    req.on("error", fail);
  });
}

function bearerMatches(req, expected) {
  const given = crypto.createHash("sha256").update(req.headers.authorization || "").digest();
  const want = crypto.createHash("sha256").update(`Bearer ${expected}`).digest();
  return crypto.timingSafeEqual(given, want);
}

/**
 * @param runTurn     (prompt) => Promise<string>  queue a turn in the glasses session
 * @param textOwner   (text) => void               deliver a late answer by iMessage
 * @param recentTexts () => Promise<string>        recent 1:1 iMessages, for context
 */
export function createGlasses({ config, codeDir, runTurn, textOwner, recentTexts, log }) {
  // Time-based start, so an app that outlives a daemon restart never holds a matching stale rev
  const state = { rev: Date.now(), screen: null, note: "", pending: 0, done: Date.now() };
  let issued = state.done; // turn ids; time-based for the same reason
  const waiters = new Set();
  const turns = []; // recent exchanges, surfaced to the owner's iMessage session
  let lastPollAt = 0;

  function bump(patch) {
    Object.assign(state, patch);
    state.rev++;
    for (const wake of [...waiters]) wake();
  }

  function setScreen(raw) {
    const screen = normalizeScreen(raw);
    bump({ screen, note: "" });
    return screen;
  }

  async function ask(text, { selected = "", source, turn = ++issued }) {
    bump({ pending: state.pending + 1, note: "" });
    const before = state.screen;
    try {
      const texts = await recentTexts().catch(() => "");
      const prompt = [
        `Message from your user (${config.owner}) through their smart glasses (${source}):`,
        `"${text}"`,
        "",
        before
          ? `On the lens right now:\n${screenToText(before)}${selected ? `\nHighlighted: ${selected}` : ""}`
          : "The lens is empty right now.",
        texts ? `\nRecent iMessages with them, for context only (already handled):\n${texts}` : "",
        "",
        "This is NOT an iMessage: do not reply with the imsg tool. The lens has two places, visible together:",
        "- MAIN SCREEN, set with mcp__glasses__show: the thing they're looking at and working with, such as a list, tasks, an agenda or details. It stays up until you replace it.",
        "- REPLY LINE, your final output: you talking to them, under the main screen. It's for what you did, an answer, or a question back.",
        "They read both at once, so never say the same thing in both. If the answer is just a sentence (\"it's empty\", \"at 3pm\"), don't call show; reply. If you do call show, the reply adds to it (\"Two left.\") and doesn't describe it.",
        "- If you change something the screen shows, make the real change first, then call show again with the full updated screen. Keep item ids stable.",
        "- Reply line: plain text, no markdown. Aim for under 100 characters; longer replies take over the main screen.",
        "- Speech is transcribed, so allow for misheard words. \"The second one\" refers to the numbering above.",
        "- Be quick: only read the files you need.",
      ].join("\n");
      const reply = (await runTurn(prompt)).trim();
      const changed = state.screen !== before && state.screen;
      turns.push({ at: Date.now(), text, reply });
      if (turns.length > 5) turns.shift();
      // Keep what's on the lens if the answer fits in the footer
      if (changed || source === "tap" || (before && reply.length <= NOTE_MAX)) bump({ note: reply.slice(0, NOTE_MAX) });
      else setScreen({ title: "", body: reply || "Done." });
      return changed ? [reply, screenToText(state.screen)].filter(Boolean).join("\n\n") : reply || "Done.";
    } catch (e) {
      log(`GLASSES ERROR: ${e.message}`);
      bump({ note: "Something went wrong. Try again." });
      throw e;
    } finally {
      bump({ pending: state.pending - 1, done: Math.max(state.done, turn) });
    }
  }

  // Fire-and-forget: the app sees the outcome through state, errors are logged in ask()
  const askInBackground = (text, opts) => ask(text, opts).catch(() => {});

  async function chatCompletion(req, res) {
    const body = JSON.parse(await readBody(req, MAX_JSON));
    const last = (body.messages || []).filter((m) => m.role === "user").at(-1)?.content;
    const text = (Array.isArray(last) ? last.map((p) => p.text || "").join(" ") : String(last || "")).trim();
    if (!text) return json(res, 400, { error: { message: "no user message" } });

    const started = Date.now();
    let answered = false;
    const answer = (content) => {
      if (answered) return;
      answered = true;
      json(res, 200, {
        id: `chatcmpl-${crypto.randomUUID()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: body.model || "igloo",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      });
    };
    const deadline = setTimeout(() => answer("On it. I'll follow up."), REPLY_DEADLINE_MS);
    res.on("close", () => {
      if (res.writableFinished) return;
      answered = true;
      clearTimeout(deadline);
      log(`GLASSES: Even hung up after ${Date.now() - started}ms`); // measures their timeout
    });

    let reply;
    try {
      reply = await ask(text, { source: "voice, Hey Even" });
    } catch {
      reply = "Something went wrong on my end. Try again.";
    }
    clearTimeout(deadline);
    log(`GLASSES: answered in ${Date.now() - started}ms${answered ? " (late)" : ""}`);
    if (!answered) answer(reply);
    else if (Date.now() - lastPollAt > APP_ACTIVE_MS) textOwner(reply);
  }

  async function select(req, res) {
    const { screenId, itemId } = JSON.parse(await readBody(req, MAX_JSON));
    const screen = state.screen;
    const item = screen?.id === screenId && screen.items.find((i) => i.id === itemId);
    if (!item) return json(res, 409, { error: "screen changed" });
    json(res, 202, { ok: true });

    if (item.done === undefined) {
      askInBackground(`Open "${item.text}"`, { selected: item.text, source: "tap" });
      return;
    }
    // Show the tick at once, then have the agent make it real; undo if that fails
    item.done = !item.done;
    bump({});
    try {
      await ask(
        `I tapped "${item.text}" to mark it ${item.done ? "done" : "not done"}. Save that. The lens already shows it.`,
        { selected: item.text, source: "tap" }
      );
    } catch {
      if (state.screen === screen) {
        item.done = !item.done;
        bump({ note: "Couldn't save that." });
      }
    }
  }

  async function audio(req, res) {
    const pcm = await readBody(req, MAX_AUDIO);
    if (!config.whisperModel) return json(res, 501, { error: "Voice isn't set up on the Mac" });
    let text;
    try {
      text = await transcribe(pcm, config);
    } catch (e) {
      log(`GLASSES TRANSCRIBE ERROR: ${e.message}`);
      return json(res, 502, { error: "Couldn't transcribe that" });
    }
    if (!text) return json(res, 422, { error: "Didn't catch that" });
    if (GOODBYE.test(text.toLowerCase().replace(/[^a-z' ]/g, "").trim())) return json(res, 200, { text, end: true });
    const turn = ++issued;
    json(res, 202, { text, turn });
    askInBackground(text, {
      turn, selected: selectedText(decodeURIComponent(req.headers["x-selected"] || "")), source: "voice" });
  }

  const selectedText = (id) => state.screen?.items.find((i) => i.id === String(id ?? ""))?.text || "";

  function poll(url, res) {
    lastPollAt = Date.now();
    const send = () => {
      clearTimeout(timer);
      waiters.delete(send);
      lastPollAt = Date.now();
      json(res, 200, { rev: state.rev, screen: state.screen, note: state.note, thinking: state.pending > 0, done: state.done });
    };
    const timer = setTimeout(send, LONG_POLL_MS);
    res.on("close", () => {
      clearTimeout(timer);
      waiters.delete(send);
    });
    if (Number(url.searchParams.get("rev")) !== state.rev) send();
    else waiters.add(send);
  }

  const APP_FILES = {
    "/app/": ["glasses/index.html", "text/html; charset=utf-8"],
    "/app/app.js": ["glasses/app.js", "text/javascript; charset=utf-8"],
    "/app/view.js": ["glasses/view.js", "text/javascript; charset=utf-8"],
    "/app/ears.js": ["glasses/ears.js", "text/javascript; charset=utf-8"],
    "/app/sdk.js": [
      "daemon/node_modules/@evenrealities/even_hub_sdk/dist/index.js",
      "text/javascript; charset=utf-8",
    ],
  };

  function json(res, status, body) {
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const key = `${req.method} ${url.pathname}`;

    if (req.method === "GET" && APP_FILES[url.pathname]) {
      const [file, type] = APP_FILES[url.pathname];
      const content = readFileSync(resolve(codeDir, file));
      res.writeHead(200, { "content-type": type, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      return res.end(content);
    }
    if (key === "POST /glasses/screen") {
      if (!bearerMatches(req, config.agentToken)) return json(res, 401, { error: "unauthorized" });
      try {
        const screen = setScreen(JSON.parse(await readBody(req, MAX_JSON)));
        return json(res, 200, { ok: true, items: screen.items.length });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (!bearerMatches(req, config.token)) return json(res, 401, { error: "unauthorized" });

    switch (key) {
      case "GET /v1/models":
        return json(res, 200, { object: "list", data: [{ id: "igloo", object: "model" }] });
      case "POST /v1/chat/completions":
        return chatCompletion(req, res);
      case "GET /glasses/state":
        return poll(url, res);
      case "POST /glasses/say": {
        const { text, selected } = JSON.parse(await readBody(req, MAX_JSON));
        if (!String(text || "").trim()) return json(res, 400, { error: "no text" });
        json(res, 202, { ok: true });
        return askInBackground(String(text).trim(), { selected: selectedText(selected), source: "typed" });
      }
      case "POST /glasses/audio":
        return audio(req, res);
      case "POST /glasses/select":
        return select(req, res);
      default:
        return json(res, 404, { error: "not found" });
    }
  }

  const server = createServer((req, res) => {
    route(req, res).catch((e) => {
      if (!(e instanceof SyntaxError)) log(`GLASSES HTTP ERROR: ${e.message}`);
      json(res, e.status || (e instanceof SyntaxError ? 400 : 500), { error: "request failed" });
    });
  });
  server.on("error", (e) => log(`GLASSES SERVER ERROR: ${e.message}`));

  return {
    listen: () => server.listen(config.port, "127.0.0.1", () => log(`GLASSES: listening on 127.0.0.1:${config.port}`)),
    server,
    /** Recent glasses exchanges, so "that thing I just said" works over iMessage too. */
    recentTurns: () =>
      turns
        .filter((t) => Date.now() - t.at < RECENT_TURN_MS)
        .map((t) => `- They said: "${t.text}" / You answered: "${t.reply}"`)
        .join("\n"),
  };
}
