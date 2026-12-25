/**
 * Glasses channel (Even G2).
 *
 * One HTTP server, two ways in, one piece of state:
 *   - "Hey Even":  OpenAI-style /v1/chat/completions (Even's Custom Agent)
 *   - Glasses app: /app/ (static), plus state/say/audio under /glasses/
 *
 * State is the agent's screen, the conversation line and the home data. The
 * agent changes it with the MCP tools in mcp/glasses-server.js; the app
 * long-polls, and decides for itself when to sleep, wake and go home.
 *
 * Binds to loopback only; a tunnel exposes it. Phone routes need `token`, the
 * agent routes need `agentToken`. /app/ is public and holds no secrets.
 */

import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import crypto from "node:crypto";
import { normalizeScreen, screenToText, renderHtml } from "./screens.js";
import { createHome } from "./home.js";
import { createAlerts } from "./alerts.js";
import { readCalendars, calendarText } from "./calendar.js";
import { forecast } from "./weather.js";
import { pageCount, homeView, countdown, chatStart, chatScreen } from "../glasses/view.js";

const REPLY_DEADLINE_MS = 45_000; // Even waits at least 15s; its real limit is undocumented, hang-ups are logged
const LONG_POLL_MS = 25_000;
const APP_ACTIVE_MS = 40_000; // app polled this recently => the lens will show late results
const MAX_JSON = 64 * 1024;
const MAX_AUDIO = 4 * 1024 * 1024 + 64 * 1024; // ~2 min of 16kHz s16le mono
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

const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** Phrases simple enough to act on without the agent. */
export function localCommand(text) {
  const t = text.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(hey |ok |okay )?(atlas )?(please |can you )?/, "").replace(/( please| now| atlas| thanks)+$/, "");
  if (/^((go|take me|back|go back|show) )?(to )?(the )?home( screen)?$/.test(t)) return "home";
  if (/^(show|open|what are|list)( me)?( my| the| all)* alerts$|^(my )?alerts$/.test(t)) return "alerts";
  if (/^(what did i miss|did i miss anything|what have i missed)$/.test(t)) return "missed";
  if (/^(clear|dismiss)( (this|that|it|the alert|that alert|this alert))?$/.test(t)) return "clear";
  if (/^(clear|dismiss)( all| everything)( of them| my| the)?( alerts)?$/.test(t)) return "clear all";
  const nth = /^(?:clear|dismiss)(?: number| alert)? (\w+)$/.exec(t)?.[1];
  const n = /^\d+$/.test(nth) ? Number(nth) : NUMBERS.indexOf(nth);
  if (n > 0) return `clear ${n}`;
  if (/^(cancel|stop|clear|end|turn off)( my| the| that| all)*( \w+)? timers?$/.test(t)) return "stop timer";
  const review = /^(?:show|pull up|open|bring up|go through|start|do)(?: me)?(?: the| my)?(?: (email|inbox|agenda))?(?: (?:review|triage|digest))$/.exec(t);
  if (review) return `review ${(review[1] ?? "").replace("inbox", "email")}`.trim();
  if (/^(hide|close)( (this|that|it|the screen))?$|^go (to sleep|dark)$/.test(t)) return "hide";
  if (/^(keep|leave) (this|that|it|the screen) (up|on|open)$|^stay (awake|on|up)$/.test(t)) return "keep";
  const tilt = /^(?:turn |switch )?(on |off )?(?:the )?(?:tilt|head tilt|look up)(?: wake| detection)?( on| off)?$/.exec(t);
  if (tilt && Boolean(tilt[1]) !== Boolean(tilt[2])) return `tilt ${(tilt[1] || tilt[2]).trim()}`;
  if (/^(show |open |read )?(me )?(the |your |my )?(chat|chad|(last )?reply)$|^what did you( just)? say$/.test(t)) return "chat";
  if (/^(show )?(me )?more$|^next( page| step| one)?$/.test(t)) return "next";
  if (/^(go )?back$|^(go )?(back|previous)( a| one)?( page| step)?$/.test(t)) return "back";
  return null;
}

/** What to show while the agent works, from the tool it just picked up. */
export function doingLabel(tool) {
  const rules = [
    [/calendar|_event|availability/i, "Checking your calendar"],
    [/superhuman|mail/i, "Checking your email"],
    [/imsg.*send/i, "Sending a text"],
    [/imsg/i, "Looking at your texts"],
    [/^mcp__glasses/, "Putting it up"],
    [/^(Edit|Write)$/, "Saving that"],
    [/^(Read|Grep|Glob)$/, "Checking my notes"],
    [/^Web|chrome/i, "Looking it up"],
  ];
  return rules.find(([re]) => re.test(tool))?.[1] ?? "Working on it";
}

const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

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

function secretMatches(given, expected) {
  const hash = (v) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(hash(given), hash(expected));
}

const bearerMatches = (req, expected) => secretMatches(req.headers.authorization || "", `Bearer ${expected}`);

/**
 * @param runTurn     (prompt, onTool, side) => Promise<string>  run a turn in the owner's session, or beside it
 * @param lane        () => { side, busyWith }    side: their session is busy, so answer from the spare one
 * @param textOwner   (text) => void               deliver a late answer by iMessage
 * @param recentTexts () => Promise<string>        recent 1:1 iMessages, for context
 */
export function createGlasses({ config, igloo, codeDir, runTurn, textOwner, recentTexts, log, events, lane = () => ({ side: false }) }) {
  // Time-based start, so an app that outlives a daemon restart never holds a matching stale rev
  const state = {
    rev: Date.now(), done: Date.now(), pending: 0,
    screen: null, screenAt: 0, keep: false, hides: 0,
    note: "", noteId: Date.now(), reply: "", chat: null, heard: "", doing: "", tilt: true, presses: 0, pressedAt: 0,
  };
  const pictures = new Map(); // screen id -> PNG, for HTML screens
  let issued = state.done; // turn ids; time-based for the same reason
  const waiters = new Set();
  const turns = []; // recent exchanges, surfaced to the owner's iMessage session
  let lastPollAt = 0;

  function bump(patch) {
    Object.assign(state, patch);
    state.rev++;
    for (const wake of [...waiters]) wake();
  }

  const home = createHome({
    igloo, tasksDir: config.tasksDir, log, events,
    connected: () => waiters.size > 0 || Date.now() - lastPollAt < 3000,
    // Texts reach the lens by themselves, so this shows even with the app closed or the phone locked
    remind: ({ title }) => config.remind !== false && textOwner(`${title} starts in 2 minutes.`),
    onChange: () => bump({}),
  });

  const alerts = createAlerts({
    file: igloo && resolve(igloo, "daemon/glasses-alerts.json"), log,
    onChange: () => bump({}),
    remind: (text) => config.remind !== false && textOwner(text),
  });

  const appOpen = () => waiters.size > 0 || Date.now() - lastPollAt < APP_ACTIVE_MS;

  const say = (note) => bump({ note, noteId: state.noteId + 1, chat: null });
  /** Something they'd want to read in full, or come back to; kept until the next one. */
  const answer = (reply) => (bump({ reply }), say(reply));
  const openChat = (text) => bump({ chat: { id: crypto.randomUUID(), text, page: 0 } });

  async function setScreen(raw) {
    if (raw.kind === "timer") {
      if (Number(raw.minutes) === 0) alerts.stopTimers((t) => t.title === raw.title);
      else alerts.startTimer(raw.title, Number(raw.minutes));
      return;
    }
    if (raw.kind === "weather") raw = { ...raw, ...(await forecast(raw.place)) };
    const screen = normalizeScreen(raw, state.screen);
    if (screen.kind === "html") {
      const png = await renderHtml(screen.html, config.chrome);
      pictures.clear();
      pictures.set(screen.id, png);
    }
    bump({ screen, screenAt: Date.now(), keep: raw.keep ?? (state.keep && state.screen?.title === screen.title), note: "", chat: null });
    return screen;
  }

  const clearScreen = () => bump({ screen: null, keep: false, chat: null });

  const showLocal = (raw) => bump({ screen: normalizeScreen(raw), screenAt: Date.now(), keep: false, note: "", chat: null });

  /** The list to number and clear from. @returns what to say if there's nothing to list */
  function showAlerts(all) {
    const items = (all ? alerts.recent() : alerts.waiting()).map((a) => ({
      id: a.id, text: [a.title, a.detail].filter(Boolean).join(": "), ...(all ? { done: Boolean(a.clearedAt) } : {}),
    }));
    if (items.length) showLocal({ kind: "list", title: all ? "Last 24 hours" : "Alerts", items });
    return items.length ? "" : all ? "Nothing in the last day." : "No alerts waiting.";
  }

  /**
   * Down through the screen's pages, then the rest of the reply; back up the same way.
   * @param chat "open", "cut" or "none": what the lens has of the last reply, if the app told us
   */
  function scroll(down, showing, chat = state.chat ? "open" : chatStart(state.note).rest ? "cut" : "none") {
    if (chat === "open" && state.chat) {
      const page = state.chat.page + (down ? 1 : -1);
      const pages = pageCount(chatScreen(state.chat));
      if (page < 0) bump({ chat: null });
      else if (page < pages) bump({ chat: { ...state.chat, page } });
      return state.chat ? `Page ${state.chat.page + 1} of ${pages}.` : "Back.";
    }
    const pages = showing === "home" ? 1 : pageCount(state.screen);
    const was = Math.min(state.screen?.page || 0, pages - 1);
    const page = was + (down ? 1 : -1);
    const steps = pages > 1 && state.screen.kind === "steps";
    if (page >= 0 && page < pages) {
      // His reply stays under the screen; a passing remark doesn't
      bump({ screen: { ...state.screen, page }, chat: null, ...(state.note === state.reply ? {} : { note: "" }) });
      return steps ? `Step ${page + 1} of ${pages}: ${state.screen.steps[page]}` : `Page ${page + 1} of ${pages}.`;
    }
    if (down && chat === "cut") return openChat(chatStart(state.note).rest), "The rest of the reply.";
    if (pages < 2) return null;
    if (!steps) return `Page ${was + 1} of ${pages}.`;
    const words = down ? "That was the last step." : "That's the first step.";
    return say(words), words;
  }

  /** @returns what to tell them, or null if this one is for the agent */
  function obey(text, showing, chat) {
    let command = localCommand(text);
    if (command === "alerts" || command === "missed") {
      const none = showAlerts(command === "missed");
      if (none) say(none);
      return none || screenToText(state.screen);
    }
    if (command?.startsWith("clear")) {
      const listed = ["Alerts", "Last 24 hours"].includes(state.screen?.title) && showing === "screen" && state.screen.title;
      const open = alerts.waiting();
      const which = command.slice(6);
      const hit = which === "all" ? open : which ? open.slice(which - 1, which) : listed || showing !== "screen" || !state.screen ? open.slice(0, 1) : [];
      if (hit.length) {
        alerts.clear((a) => hit.includes(a));
        if (listed && showAlerts(listed !== "Alerts")) clearScreen();
        const words = which === "all" ? `Cleared ${plural(hit.length, "alert")}.` : "Cleared.";
        return say(words), words;
      }
      if (which === "all" || (which && listed)) return say("Nothing to clear."), "Nothing to clear.";
      if (which) return null;
      command = "hide";
    }
    if (command === "stop timer") {
      const n = alerts.stopTimers();
      const words = n ? `Stopped ${plural(n, "timer")}.` : "No timer is running.";
      return say(words), words;
    }
    if (command?.startsWith("review")) {
      const review = alerts.review(command.slice(7));
      if (!review) return null;
      showLocal({ kind: "review", stay: 60, ...review });
      return screenToText(state.screen);
    }
    if (command === "chat") {
      if (!state.reply) return say("Nothing yet."), "Nothing yet.";
      return openChat(state.reply), state.reply;
    }
    if (command === "home") return clearScreen(), say(""), "Home.";
    if (command === "hide") return bump({ screen: null, keep: false, note: "", chat: null, hides: state.hides + 1 }), "Hidden.";
    if (command === "keep") return bump({ keep: true }), say("Staying up."), "Staying up.";
    if (command?.startsWith("tilt")) {
      const on = command === "tilt on";
      const words = on ? "Look up is on." : "Look up is off. Tap to wake.";
      return bump({ tilt: on }), say(words), words;
    }
    return command === "next" || command === "back" ? scroll(command === "next", showing, chat) : null;
  }

  function onTheLens(showing) {
    const v = homeView(home.get(), Date.now());
    const tasks = home.get()?.tasks ?? [];
    const earlier = state.screen && screenToText(state.screen);
    if (state.screen && showing !== "home") {
      const pages = pageCount(state.screen);
      const page = pages > 1 ? ` (they're on page ${(state.screen.page || 0) + 1} of ${pages})` : "";
      return `On the main screen right now${page}, a ${state.screen.kind} screen:\n${earlier}`;
    }
    return [
      `The home screen is up. It currently reads: ${v.hero}, ${v.label}.`,
      tasks.length && `Today's open tasks, in order (home shows the first few):\n${tasks.map((t, i) => `${i + 1}. ${t}`).join("\n")}`,
      earlier && `Your last screen, no longer showing:\n${earlier}`,
    ].filter(Boolean).join("\n");
  }

  /** Reviews still open, for any turn that might be the answer to one. */
  function openReviews() {
    const open = alerts.reviews();
    if (!open.length) return "";
    return `Waiting on their glasses for an answer: ${open.map((r) => r.title).join(", ")}. If they've now answered one, act on it, then call mcp__glasses__review_done with its title.`;
  }

  async function ask(text, { showing = "", source, turn = ++issued, more = false }) {
    bump({ pending: state.pending + 1, note: "", chat: null, heard: more ? `${state.heard} ${text}` : text, doing: "" });
    const before = state.screen;
    try {
      const texts = await recentTexts().catch(() => "");
      const { side, busyWith } = lane();
      const waiting = alerts.waiting().map((a) => `- ${[a.title, a.detail].filter(Boolean).join(": ")}`).join("\n");
      const timers = alerts.forLens().timers.filter((t) => t.endsAt > Date.now()).map((t) => `${t.title}, ${countdown(t.endsAt, Date.now())} left`).join("; ");
      const prompt = [
        `Message from your user (${config.owner}) through their smart glasses (${source}):`,
        `"${text}"`,
        more && "They were still talking when their last message was sent, so this continues it. Treat the two as one request, and fix anything you did on half of it.",
        "",
        onTheLens(showing),
        timers && `Timers running: ${timers}`,
        waiting && `Alerts waiting on their glasses:\n${waiting}`,
        openReviews(),
        side && `Your main session with them is busy${busyWith ? ` (${busyWith})` : ""}, so you're answering here meanwhile. Don't redo that work; if they ask about it, say it's still going.`,
        side && texts && `Recent iMessages with them, for context only (already handled):\n${texts}`,
        "",
        "This came from their glasses, NOT iMessage: do not reply with the imsg tool. The lens has two places, visible together:",
        "- MAIN SCREEN, set with mcp__glasses__show: something to look at or work with. Pick the kind that fits: list, stat (one big number), stats (two to four), chart (line, bar, stacked, donut, ranked; line and bar can compare a few series), goal (progress), weather (give the city; the forecast is looked up for you), pair (two of those side by side), agenda, steps (instructions, one at a time), text. timer runs small in the corner and takes over when it's done, so it never replaces the screen. You send the data; it's drawn for you. Use html only when none of them can do it.",
        "- CHAT, your final output: you talking to them, in two lines under the main screen, with the rest a scroll away. It's for what you did, an answer, or a question back.",
        "They read both at once, so never say the same thing in both. If the answer is just a sentence (\"it's empty\", \"at 3pm\"), don't call show; reply. If you do call show, the reply adds to it (\"Two left.\") and doesn't describe it.",
        "- If you change something the screen shows, make the real change first, then call show again with the full updated screen. Keep the title, kind and item ids the same.",
        "- The lens goes dark after a while and looking up wakes it. `stay` is how many seconds a screen is lit: about the time it takes to read, 20 if you leave it out.",
        "- Set `ongoing` only if they'll look at it again while doing something (shopping, cooking, packing). It then comes back on every look up until it's finished. Steps have it already. Leave it off for answers, charts and agendas. When they say they're done with it, call mcp__glasses__home.",
        "- Number things they might pick from.",
        "- Lists, steps, long text and agendas page by themselves when they swipe or say \"more\", \"next\" or \"back\", then on into the rest of your reply. If \"more\" reaches you, they've seen all of it: show the next part, or more detail, whichever fits.",
        config.tasksDir && `- Their tasks are lines under a "### YYYY-MM-DD" heading in ${config.tasksDir}/YYYY-MM.md, top first. Home shows only today's heading. Today's tasks go there as "- [ ] Task"; finished ones become "- [x]"; ones for a later day become an all-day event on their personal calendar.`,
        "- Before you buy anything, message anyone else or delete something, call show with kind confirm and the exact details: for a message, who it's to in the title and every word of it in the body. Then stop and wait for a clear yes in their next message. Do exactly what was shown; if anything changes, show it again and ask again. No answer means no. Once it's done or dropped, call mcp__glasses__home.",
        "- To see what's on their calendar, use mcp__glasses__calendar: it has every event on every calendar. Superhuman's own list leaves out flights and bookings, so use Superhuman only to add or change events.",
        "- Chat is plain text, no markdown. Say what's worth saying, as long as that takes. Lead with the point: the first 90 characters or so are what they see without scrolling.",
        "- Speech is transcribed, so allow for misheard words. \"The second one\" refers to the numbering above.",
        "- Be quick: only read the files you need.",
      ].filter((l) => typeof l === "string").join("\n");
      const reply = (await runTurn(prompt, (tool) => bump({ doing: doingLabel(tool) }), side)).trim();
      const changed = state.screen !== before && state.screen;
      if (side) turns.push({ at: Date.now(), text, reply }); // their own session already has the rest
      if (turns.length > 5) turns.shift();
      if (reply || !changed) answer(reply || "Done.");
      home.refresh(); // the turn may have changed a meeting or a task
      return changed ? [reply, screenToText(state.screen)].filter(Boolean).join("\n\n") : reply || "Done.";
    } catch (e) {
      log(`GLASSES ERROR: ${e.message}`);
      answer("Something went wrong. Try again.");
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
      reply = obey(text) ?? (await ask(text, { source: "voice, Hey Even" }));
    } catch {
      reply = "Something went wrong on my end. Try again.";
    }
    clearTimeout(deadline);
    log(`GLASSES: answered in ${Date.now() - started}ms${answered ? " (late)" : ""}`);
    if (!answered) answer(reply);
    else if (Date.now() - lastPollAt > APP_ACTIVE_MS) textOwner(reply);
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
    if (localCommand(text) === "hide") return obey(text), json(res, 200, { text, end: true });
    const turn = ++issued;
    json(res, 202, { text, turn });
    if (obey(text, req.headers["x-showing"], req.headers["x-chat"]) !== null) return bump({ done: Math.max(state.done, turn) });
    askInBackground(text, { turn, showing: req.headers["x-showing"], source: "voice", more: req.headers["x-more"] === "1" });
  }

  function poll(url, res) {
    lastPollAt = Date.now();
    home.refreshIfStale();
    const send = () => {
      clearTimeout(timer);
      waiters.delete(send);
      lastPollAt = Date.now();
      const { rev, done, screen, keep, hides, note, noteId, reply, chat, heard, doing, tilt, presses, pressedAt } = state;
      json(res, 200, {
        rev, done, keep, hides, note, noteId, chat, heard, doing, tilt, screen, presses, remark: note !== reply, alerts: alerts.forLens(),
        pressAge: Date.now() - pressedAt,
        screenAge: Date.now() - state.screenAt, home: home.get(), thinking: state.pending > 0,
      });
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
    ...Object.fromEntries(["app", "view", "draw", "ink", "charts", "ears", "voices", "look", "still", "wear"].map(
      (f) => [`/app/${f}.js`, [`glasses/${f}.js`, "text/javascript; charset=utf-8"]]
    )),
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
    // An iPhone Shortcut calls this. Its secret can only turn the glasses' mic on or send what they said.
    if (config.pressToken && url.pathname.startsWith("/glasses/press/")) {
      if (!secretMatches(url.pathname.slice(15), config.pressToken)) return json(res, 401, { error: "unauthorized" });
      const open = appOpen();
      if (open) bump({ presses: state.presses + 1, pressedAt: Date.now() });
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      return res.end(open ? "ok" : "Atlas isn't open on your glasses.");
    }
    // Coding agents on this Mac. Their token can only raise and clear alerts.
    if (key === "POST /glasses/alert") {
      if (!config.alertToken || !bearerMatches(req, config.alertToken)) return json(res, 401, { error: "unauthorized" });
      const body = JSON.parse(await readBody(req, MAX_JSON));
      if (!body.key) return json(res, 400, { error: "key is required" });
      try {
        body.clear ? alerts.clear((a) => a.key === body.key) : alerts.add(body);
        return json(res, 200, { ok: true });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (["screen", "home", "nudge", "review", "review-done"].some((p) => key === `POST /glasses/${p}`)) {
      if (!bearerMatches(req, config.agentToken)) return json(res, 401, { error: "unauthorized" });
      try {
        const body = JSON.parse((await readBody(req, MAX_JSON)).toString() || "{}");
        let showing;
        if (key.endsWith("home")) clearScreen();
        else if (key.endsWith("screen")) {
          const screen = await setScreen(body);
          if (screen?.kind === "weather") showing = screenToText(screen); // the agent hasn't seen the numbers
        }
        else if (key.endsWith("review")) {
          const { title, needs, rest } = normalizeScreen({ ...body, kind: "review" });
          if (!title) throw new Error("title is required");
          alerts.addReview({ title, needs, rest });
        } else if (key.endsWith("review-done")) {
          if (!alerts.endReview(body.title)) throw new Error(`no open review called "${body.title}"`);
          if (state.screen?.kind === "review") clearScreen();
        } else alerts.add({ level: body.level, title: body.title, detail: body.detail });
        return json(res, 200, { ok: true, showing, open: appOpen() });
      } catch (e) {
        return json(res, 400, { error: e.message });
      }
    }
    if (key === "POST /glasses/calendar") {
      if (!bearerMatches(req, config.agentToken)) return json(res, 401, { error: "unauthorized" });
      const { start, end = start } = JSON.parse(await readBody(req, 1024));
      const [from, to] = [start, end].map((d) => (/^\d{4}-\d\d-\d\d$/.test(d) ? new Date(`${d}T00:00`) : new Date(NaN)));
      to.setDate(to.getDate() + 1); // through the end of the last day
      if (!(to > from) || to - from > 100 * 86_400_000) return json(res, 400, { error: "start and end must be YYYY-MM-DD, at most 100 days apart" });
      try {
        return json(res, 200, { ok: true, text: calendarText(await readCalendars(igloo, from.getTime(), to.getTime())) });
      } catch (e) {
        return json(res, 502, { error: e.message });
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
        const text = String(JSON.parse(await readBody(req, MAX_JSON)).text || "").trim();
        if (!text) return json(res, 400, { error: "no text" });
        json(res, 202, { ok: true });
        return obey(text, req.headers["x-showing"], req.headers["x-chat"]) ?? askInBackground(text, { showing: req.headers["x-showing"], source: "typed" });
      }
      case "POST /glasses/audio":
        return audio(req, res);
      case "GET /glasses/picture": {
        const png = pictures.get(url.searchParams.get("id"));
        if (!png) return json(res, 404, { error: "no picture" });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        return res.end(png);
      }
      case "POST /glasses/warned":
      case "POST /glasses/dismissed": {
        const about = String(JSON.parse(await readBody(req, 4096)).key);
        if (key.endsWith("dismissed")) alerts.dismiss(about);
        else if (about.startsWith("timer:")) alerts.confirm(about);
        else home.warned(about);
        return json(res, 200, { ok: true });
      }
      case "POST /glasses/seen":
        alerts.seen([].concat(JSON.parse(await readBody(req, 4096)).ids ?? []));
        return json(res, 200, { ok: true });
      case "POST /glasses/page": {
        const { to } = JSON.parse(await readBody(req, 1024));
        if (["next", "back"].includes(to)) scroll(to === "next", req.headers["x-showing"], req.headers["x-chat"]);
        return json(res, 200, { ok: true });
      }
      case "POST /glasses/battery": {
        const b = JSON.parse(await readBody(req, 1024));
        const entry = { at: new Date().toISOString() };
        for (const k of ["level", "worn", "inCase", "charging", "off", "tilt"]) if (["number", "boolean"].includes(typeof b[k])) entry[k] = b[k];
        if (typeof b.still === "number") entry.still = b.still;
        entry.reads = Math.round(Number(b.used?.reads) || 0);
        for (const k of ["all", "lit", "mic", "tilt"]) entry[`${k}S`] = Math.round(Number(b.used?.[k]) || 0);
        if (igloo) appendFileSync(resolve(igloo, "daemon/battery.log"), JSON.stringify(entry) + "\n");
        return json(res, 200, { ok: true });
      }
      case "POST /glasses/mic": {
        const { onMs, voices, directions, taps, strays } = JSON.parse(await readBody(req, 4096));
        log(`GLASSES MIC: ${JSON.stringify({ onMs, voices, directions, taps, strays })}`);
        return json(res, 200, { ok: true });
      }
      case "POST /glasses/look": {
        const seen = JSON.parse(await readBody(req, 1024));
        log(`GLASSES LOOK: ${JSON.stringify({ swing: Number(seen.swing), rest: (seen.rest || []).map(Number), at: (seen.at || []).map(Number) })}`);
        return json(res, 200, { ok: true });
      }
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
    openReviews,
    /** Recent glasses exchanges from the spare session, so "that thing I just said" works over iMessage too. */
    recentTurns: () =>
      turns
        .filter((t) => Date.now() - t.at < RECENT_TURN_MS)
        .map((t) => `- They said: "${t.text}" / You answered: "${t.reply}"`)
        .join("\n"),
  };
}
