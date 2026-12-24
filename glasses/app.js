import { waitForEvenAppBridge, OsEventTypeList as Ev } from "@evenrealities/even_hub_sdk";
import { render, moveCursor, carryCursor } from "./view.js";
import { createEars } from "./ears.js";

const token = new URLSearchParams(location.search).get("t") || "";
const MAX_TALK_MS = 30_000;

const view = { screen: null, note: "", thinking: false, listening: false, offline: false };
let cursor = 0;
let bridge = null;

// ── Hub ─────────────────────────────────────────────────────────────────────

async function call(path, { body, headers = {}, method = "POST", timeout = 35_000 } = {}) {
  const res = await fetch(path, {
    method,
    body,
    headers: { authorization: `Bearer ${token}`, ...headers },
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function sync() {
  let rev = 0;
  for (;;) {
    try {
      const s = await call(`/glasses/state?rev=${rev}`, { method: "GET" });
      rev = s.rev;
      cursor = carryCursor(view.screen, s.screen, cursor);
      Object.assign(view, { screen: s.screen, note: s.note, thinking: s.thinking, offline: false });
      doneTurn = s.done;
      draw();
      listenAgain();
    } catch (e) {
      view.offline = true;
      if (e.status === 401) view.screen = { title: "Not paired", body: "Wrong or missing token.", items: [] };
      draw();
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function send(path, opts) {
  try {
    return await call(path, opts);
  } catch (e) {
    view.note = e.status ? e.message : "Couldn't reach the Mac";
    draw();
  }
}

const post = (path, body) =>
  send(path, { body: JSON.stringify(body), headers: { "content-type": "application/json" } });

// ── Lens ────────────────────────────────────────────────────────────────────

const box = (containerID, containerName, yPosition, height, textColor, isEventCapture) => ({
  xPosition: 0, yPosition, width: 576, height, containerID, containerName, textColor, isEventCapture, paddingLength: 2,
});
const BOXES = {
  head: box(1, "head", 0, 34, 2, 0),
  body: box(2, "body", 34, 168, 4, 1),
  foot: box(3, "foot", 202, 86, 2, 0),
};

const LENS_TIMEOUT_MS = 4000;
let shown = {};
let drawing = false;
let dirty = false;
let retry = null;

/** Send only what changed, one update at a time; bursts collapse to the latest state. */
async function draw() {
  const next = render(view, cursor);
  document.getElementById("mirror").textContent = `${next.head}\n\n${next.body}\n\n${next.foot}`;
  dirty = true;
  if (!bridge || drawing) return;
  drawing = true;
  try {
    while (dirty) {
      dirty = false;
      const want = render(view, cursor);
      for (const name of Object.keys(BOXES)) {
        if (shown[name] === want[name]) continue;
        const { containerID, containerName } = BOXES[name];
        // Without the timeout, one lost Bluetooth reply would freeze the lens for good
        const sent = await Promise.race([
          bridge.textContainerUpgrade({ containerID, containerName, content: want[name] }),
          new Promise((r) => setTimeout(r, LENS_TIMEOUT_MS, false)),
        ]).catch(() => false);
        shown[name] = sent ? want[name] : null;
        if (!sent) {
          console.warn(`lens update failed: ${name}`);
          clearTimeout(retry);
          retry = setTimeout(draw, 1000);
        }
      }
    }
  } finally {
    drawing = false;
  }
}

// ── Talking ─────────────────────────────────────────────────────────────────

//
// A conversation is: listen, send, wait for the answer, listen again. It ends
// after a stretch of quiet, a goodbye, or a double-tap. The mic is only on
// while the lens says "Listening...".

const MAX_MISSES = 2;
let ears = null; // non-null while the mic is on
let talkTimer = null;
let talking = false; // in a conversation
let waitingFor = 0; // turn whose answer reopens the mic
let doneTurn = 0;
let misses = 0;

async function listen() {
  if (ears) return;
  const mine = (ears = createEars());
  waitingFor = 0;
  view.listening = true;
  draw();
  // Wall clock as well as audio time, in case the mic goes silent on us
  talkTimer = setTimeout(() => finishUtterance(), MAX_TALK_MS);
  const ok = await bridge.audioControl(true).catch(() => false);
  if (!ok && ears === mine) endConversation("Microphone unavailable");
}

async function micOff() {
  clearTimeout(talkTimer);
  ears = null;
  view.listening = false;
  await bridge.audioControl(false).catch(() => {});
}

function startConversation() {
  talking = true;
  misses = 0;
  return listen();
}

function endConversation(problem = "") {
  talking = false;
  waitingFor = 0;
  if (problem) view.note = problem; // otherwise the last reply stays up, as it does on the Mac
  const off = ears ? micOff() : null;
  draw();
  return off;
}

async function finishUtterance() {
  if (!ears) return;
  if (!ears.heardSpeech()) return endConversation();
  const audio = new Blob(ears.audio());
  view.thinking = true;
  const off = micOff();
  draw();
  await off;
  try {
    const heard = await call("/glasses/audio", {
      body: audio,
      headers: {
        "content-type": "application/octet-stream",
        "x-selected": encodeURIComponent(view.screen?.items[cursor]?.id ?? ""),
      },
    });
    misses = 0;
    if (heard.end) {
      view.thinking = false;
      return endConversation();
    }
    if (talking && !ears) waitingFor = heard.turn;
    listenAgain(); // the answer may already be in
  } catch (e) {
    view.thinking = false;
    if (e.status === 422 && talking && ++misses < MAX_MISSES) return listen();
    endConversation(e.status ? e.message : "Couldn't reach the Mac");
  }
}

function listenAgain() {
  if (talking && !ears && waitingFor && doneTurn >= waitingFor) listen();
}

// ── Input ───────────────────────────────────────────────────────────────────

function onEvent(event) {
  if (event.audioEvent) {
    const verdict = ears?.hear(event.audioEvent.audioPcm);
    if (verdict === "done") finishUtterance();
    if (verdict === "quiet") endConversation();
    return;
  }
  const input = event.sysEvent ?? event.textEvent;
  if (!input) return;
  const items = view.screen?.items ?? [];
  // The host drops zero-valued fields, so a click can arrive with no eventType
  switch (input.eventType ?? Ev.CLICK_EVENT) {
    case Ev.SCROLL_TOP_EVENT:
      cursor = moveCursor(cursor, -1, items.length);
      return draw();
    case Ev.SCROLL_BOTTOM_EVENT:
      cursor = moveCursor(cursor, 1, items.length);
      return draw();
    case Ev.LONG_PRESS_EVENT:
      return startConversation();
    case Ev.LONG_PRESS_RELEASE_EVENT:
      // Talked while holding: send now. Just held briefly: keep listening hands-free.
      return ears?.heardSpeech() ? finishUtterance() : undefined;
    case Ev.CLICK_EVENT:
      if (ears) return finishUtterance();
      if (items[cursor]) return post("/glasses/select", { screenId: view.screen.id, itemId: items[cursor].id });
      return startConversation();
    case Ev.DOUBLE_CLICK_EVENT:
      if (talking) return endConversation();
      return bridge.shutDownPageContainer(1);
    case Ev.FOREGROUND_EXIT_EVENT:
    case Ev.ABNORMAL_EXIT_EVENT:
    case Ev.SYSTEM_EXIT_EVENT:
      return endConversation(); // never leave the mic on behind another screen
  }
}

// ── Start ───────────────────────────────────────────────────────────────────

document.getElementById("say").addEventListener("submit", (e) => {
  e.preventDefault();
  const field = document.getElementById("text");
  const text = field.value.trim();
  if (!text) return;
  field.value = "";
  post("/glasses/say", { text, selected: view.screen?.items[cursor]?.id });
});

sync(); // the phone page works even before the glasses connect

const b = await waitForEvenAppBridge();
const first = render(view, cursor);
const result = await b.createStartUpPageContainer({
  containerTotalNum: 3,
  textObject: Object.entries(BOXES).map(([name, props]) => ({ ...props, content: first[name] })),
});
if (result !== 0) console.error(`lens page was not created: ${result}`);
shown = first;
bridge = b;
b.onEvenHubEvent(onEvent);
draw();
