import { waitForEvenAppBridge, OsEventTypeList as Ev } from "@evenrealities/even_hub_sdk";
import { recall, textPage, strip, headsUp, DEFAULT_STAY_S } from "./view.js";
import { tiles, mirror, TILES, W, H } from "./draw.js";
import { createEars } from "./ears.js";
import { createLook } from "./look.js";
import { createWear } from "./wear.js";

const token = new URLSearchParams(location.search).get("t") || "";
const MAX_TALK_MS = 30_000;
const FORGET_NOTE_MS = 5 * 60_000;
const NOTE_MS = 30_000; // on a screen that stays lit
const BATTERY_MS = 5 * 60_000;
const $ = (id) => document.getElementById(id);

// What the Mac last told us, plus what only this app knows
const hub = { screen: null, keep: false, note: "", noteId: 0, heard: "", doing: "", nudge: null, home: null, thinking: false, done: 0, hides: 0, tilt: true };
const local = { listening: false, offline: false, problem: "", hiddenNote: 0, seenNudge: null, picture: null };
let bridge = null;

// ── Hub ─────────────────────────────────────────────────────────────────────

async function call(path, { body, headers = {}, method = "POST", timeout = 35_000, raw = false } = {}) {
  const res = await fetch(path, {
    method,
    body,
    headers: { authorization: `Bearer ${token}`, ...headers },
    signal: AbortSignal.timeout(timeout),
  });
  if (res.ok && raw) return res.blob();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function sync() {
  let rev = 0;
  for (;;) {
    try {
      const s = await call(`/glasses/state?rev=${rev}`, { method: "GET" });
      if (s.screen?.kind === "html" && s.screen.id !== hub.screen?.id) {
        local.picture = await createImageBitmap(await call(`/glasses/picture?id=${s.screen.id}`, { method: "GET", raw: true })).catch(() => null);
      }
      const first = !rev;
      rev = s.rev;
      local.offline = false;
      take(s, first);
      listenAgain();
    } catch (e) {
      local.offline = true;
      if (e.status === 401) local.problem = "Not paired: wrong or missing token";
      draw();
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Apply a new state from the Mac, waking the lens if there's something new to see. */
function take(s, first) {
  const old = { ...hub };
  Object.assign(hub, s);
  const now = Date.now();
  if (first) {
    usedAt = now - (s.screenAge || 0);
    sleptAt = s.screen ? usedAt + stayMs(s.screen) : 0;
    showing = recall({ ...s, usedAt, sleptAt, now });
    local.hiddenNote = s.noteId;
    return wake();
  }
  if (s.hides !== old.hides) {
    alert = null;
    showing = "home";
    local.hiddenNote = s.noteId;
    return sleep();
  }
  if (s.thinking || s.noteId !== old.noteId) usedAt = now;
  if (s.noteId !== old.noteId) {
    local.problem = "";
    noteAt = now;
  }
  if (s.screen?.id !== old.screen?.id) {
    showing = s.screen ? "screen" : "home";
    usedAt = now;
    return wake();
  }
  const news =
    s.noteId !== old.noteId || (s.nudge && s.nudge.id !== old.nudge?.id) || s.keep !== old.keep ||
    s.screen?.page !== old.screen?.page || (s.thinking && !old.thinking);
  news ? wake() : draw();
}

async function send(path, opts) {
  try {
    return await call(path, opts);
  } catch (e) {
    local.problem = e.status ? e.message : "Couldn't reach the Mac";
    wake();
  }
}

const post = (path, body) =>
  send(path, { body: JSON.stringify(body), headers: { "content-type": "application/json", "x-showing": showing } });

// ── Awake or asleep ─────────────────────────────────────────────────────────
//
// Asleep, the app stays open behind a blank lens. A head lift, a touch or
// something new from the Mac wakes it.

let showing = "home"; // or "screen", the agent's
let asleep = false;
let awakeUntil = 0;
let sleptAt = 0;
let usedAt = 0; // last time they talked or the screen changed
let glanced = false; // woken by a look, so what's up has been seen

// Two minutes before a meeting this covers whatever is up, dark or not, until
// the meeting starts or they touch or talk
let alert = null;
const alerted = new Set();

const stayMs = (screen) => (screen?.stay ?? DEFAULT_STAY_S) * 1000;
const busy = () => talking || local.listening || hub.thinking;

function wake(looked = false) {
  const now = Date.now();
  if (wear.off(now)) return asleep ? undefined : sleep(); // nobody to see it
  if (asleep) {
    showing = recall({ ...hub, usedAt, sleptAt, now });
    if (now - sleptAt > FORGET_NOTE_MS && hub.noteId === noteAtSleep) local.hiddenNote = hub.noteId;
  }
  glanced = looked;
  asleep = false;
  awakeUntil = now + (showing === "screen" ? stayMs(hub.screen) : DEFAULT_STAY_S * 1000);
  draw();
}

let noteAtSleep = 0;
let noteAt = 0;
function sleep() {
  if (glanced && hub.nudge) local.seenNudge = hub.nudge.id;
  noteAtSleep = hub.noteId;
  local.problem = "";
  asleep = true;
  awakeUntil = 0;
  sleptAt = Date.now();
  draw();
}

let lastTick = Date.now();
function tick() {
  const now = Date.now();
  const off = wear.off(now);
  power(now, off);
  const timer = hub.screen?.kind === "timer" && hub.screen;
  if (timer && lastTick < timer.endsAt && now >= timer.endsAt) {
    showing = "screen";
    asleep = false;
    wake();
  }
  const soon = headsUp(hub.home, now);
  // Off their face, leave it unconfirmed so the Mac sends a text instead
  if (soon && !off && !alerted.has(soon.key)) {
    alerted.add(soon.key);
    alert = { ...soon, since: now };
    if (asleep) wake();
  }
  if (alert && now > alert.start + 5000) {
    alert = null;
    wake();
  }
  if (busy()) noteAt = Math.max(noteAt, now - 10_000); // don't pull a reply away mid-conversation
  if (!asleep && hub.note && local.hiddenNote !== hub.noteId && now - noteAt > NOTE_MS) {
    local.hiddenNote = hub.noteId;
    draw();
  }
  const newMinute = Math.floor(now / 60_000) !== Math.floor(lastTick / 60_000);
  lastTick = now;
  if (asleep) return;
  if (alert) {
    awakeUntil = Math.max(awakeUntil, now + 2000);
    if (now - alert.since < 9000 || Math.floor(now / 10_000) !== Math.floor((now - 1000) / 10_000)) draw();
  }
  if (busy()) awakeUntil = Math.max(awakeUntil, now + 10_000);
  if (now > awakeUntil && !hub.keep) return sleep();
  if (newMinute || hub.thinking || (timer && showing === "screen" && now < timer.endsAt + 1000)) draw();
}

// ── Power ───────────────────────────────────────────────────────────────────
//
// Off their face the lens stays dark and tilt isn't read. The battery level goes
// to the Mac with what was running since the last report, so drain can be compared.

const wear = createWear();
let look = createLook();
let tiltOn = null; // null: not known, ask again
let settingTilt = false;
let wasOff = false;
let used = { lit: 0, mic: 0, tilt: 0, all: 0 }; // seconds
let reported = "";
let reportedAt = 0;
let reporting = false;
let powerAt = Date.now();

function power(now, off) {
  const s = (now - powerAt) / 1000;
  powerAt = now;
  used.all += s;
  if (!asleep) used.lit += s;
  if (ears) used.mic += s;
  if (tiltOn) used.tilt += s;
  if (off && !wasOff) {
    alert = null;
    endConversation();
    sleep();
  }
  wasOff = off;
  setTilt(!off && hub.tilt !== false);
  reportBattery(now, off);
}

async function setTilt(on) {
  if (!bridge || settingTilt || tiltOn === on) return;
  settingTilt = true;
  if (await tell(bridge.imuControl(on, 300))) {
    if (on) look = createLook(); // the old resting tilt means nothing now
    tiltOn = on;
  }
  settingTilt = false;
}

async function reportBattery(now, off) {
  const status = { ...wear.status(), off, tilt: Boolean(tiltOn) };
  const key = JSON.stringify(status);
  if (status.level === undefined || reporting || (key === reported && now - reportedAt < BATTERY_MS)) return;
  reporting = true;
  const sent = used;
  used = { lit: 0, mic: 0, tilt: 0, all: 0 };
  try {
    await call("/glasses/battery", { body: JSON.stringify({ ...status, used: sent }), timeout: 5000 });
    reported = key;
    reportedAt = now;
  } catch {
    for (const k in used) used[k] += sent[k]; // goes with the next one
  }
  reporting = false;
}

// ── Lens ────────────────────────────────────────────────────────────────────

const box = (containerID, containerName, [xPosition, yPosition, width, height], textColor, isEventCapture = 0) => ({
  containerID, containerName, xPosition, yPosition, width, height, textColor, isEventCapture, paddingLength: 2,
});
const MARK = box(3, "mark", [12, 230, 34, 58], 4);
const WORDS = box(4, "words", [48, 230, 528, 58], 3);
const PAGES = {
  blank: { texts: [box(9, "blank", [0, 0, 576, 288], 4, 1)], images: [] },
  text: { texts: [box(1, "title", [14, 0, 562, 34], 2), box(2, "body", [14, 44, 562, 184], 4, 1), MARK, WORDS], images: [] },
  picture: {
    texts: [MARK, { ...WORDS, isEventCapture: 1 }],
    images: TILES.map(([xPosition, yPosition], i) => ({
      containerID: 5 + i, containerName: `tile${i}`, xPosition, yPosition, width: W / 2, height: H / 2,
    })),
  },
};

const LENS_TIMEOUT_MS = 4000;
let shown = { page: "blank", texts: {}, tiles: [] };
let drawing = false;
let dirty = false;
let retry = null;

async function wanted() {
  if (asleep) return { page: "blank", texts: { blank: " " }, tiles: [] };
  const now = Date.now();
  const s = strip({
    note: local.problem || (hub.noteId !== local.hiddenNote && hub.note) || "",
    // Until the Mac has the new words, heard and doing are still the last turn's
    ...(hub.thinking ? { heard: hub.heard, doing: hub.doing } : {}),
    thinking: hub.thinking || waitingForWords,
    nudge: hub.nudge?.id !== local.seenNudge ? hub.nudge : null,
    listening: local.listening, offline: local.offline,
  }, Math.floor(now / 1000));
  const texts = { mark: s.mark, words: s.words };
  if (!alert && showing === "screen" && hub.screen && ["text", "list"].includes(hub.screen.kind)) {
    return { page: "text", texts: { ...textPage(hub.screen), ...texts }, tiles: [] };
  }
  const view = { showing: hub.screen ? showing : "home", screen: hub.screen, home: hub.home, picture: local.picture, alert, blink: alert && now - alert.since < 8000 && Math.floor((now - alert.since) / 1000) % 2 === 1 };
  return { page: "picture", texts, tiles: await tiles(view, now) };
}

/** One lens call; false if it failed or went quiet. Without the timeout, one lost Bluetooth reply would freeze the lens for good. */
const tell = (promise) =>
  Promise.race([promise, new Promise((r) => setTimeout(r, LENS_TIMEOUT_MS, false))]).catch(() => false);

/** Send only what changed, one update at a time; bursts collapse to the latest state. */
async function draw() {
  dirty = true;
  if (drawing) return;
  drawing = true;
  let ok = true;
  try {
    while (dirty && ok) {
      dirty = false;
      const want = await wanted();
      showOnPhone(want);
      const showingAlert = alert;
      if (bridge) ok = await push(want);
      // Tell the Mac it's really on the lens; otherwise it sends a text instead
      if (bridge && ok && showingAlert && !showingAlert.confirmed && !dirty) {
        showingAlert.confirmed = true;
        call("/glasses/warned", { body: JSON.stringify({ key: showingAlert.key }) }).catch(() => (showingAlert.confirmed = false));
      }
    }
  } catch (e) {
    console.error(`draw: ${e.message}`);
    ok = false;
  } finally {
    drawing = false;
  }
  if (!ok) {
    clearTimeout(retry);
    retry = setTimeout(draw, 1000);
  }
}

async function push(want) {
  const page = PAGES[want.page];
  if (shown.page !== want.page) {
    const ok = await tell(bridge.rebuildPageContainer({
      containerTotalNum: page.texts.length + page.images.length,
      textObject: page.texts.map((t) => ({ ...t, content: want.texts[t.containerName] })),
      imageObject: page.images,
    }));
    // Unknown state after a failure: rebuild again next time
    shown = ok ? { page: want.page, texts: { ...want.texts }, tiles: [] } : { page: "", texts: {}, tiles: [] };
    if (!ok) return false;
  }
  for (const { containerID, containerName } of page.texts) {
    const content = want.texts[containerName];
    if (shown.texts[containerName] === content) continue;
    if (!(await tell(bridge.textContainerUpgrade({ containerID, containerName, content })))) {
      shown.texts[containerName] = null;
      return false;
    }
    shown.texts[containerName] = content;
  }
  for (const [i, { containerID, containerName }] of page.images.entries()) {
    if (shown.tiles[i] === want.tiles[i].key) continue;
    if (dirty) return true; // something newer is waiting; words go first
    const result = await tell(bridge.updateImageRawData({ containerID, containerName, imageData: want.tiles[i].png }));
    if (result !== "success") {
      console.warn(`tile ${i}: ${result}`);
      shown.tiles[i] = null;
      return false;
    }
    shown.tiles[i] = want.tiles[i].key;
  }
  return true;
}

function showOnPhone({ page, texts }) {
  $("lens").dataset.page = page;
  $("title").textContent = texts.title ?? "";
  $("body").textContent = texts.body ?? "";
  $("words").textContent = `${texts.mark ?? ""} ${texts.words ?? ""}`.trim();
}

// ── Talking ─────────────────────────────────────────────────────────────────

//
// A conversation is: listen, send, wait for the answer, listen again. It ends
// after a stretch of quiet, a goodbye, or a double-tap. The mic is only on
// while the lens shows the listening mark.

const MAX_MISSES = 2;
let ears = null; // non-null while the mic is on
let talkTimer = null;
let talking = false; // in a conversation
let waitingFor = 0; // turn whose answer reopens the mic
let waitingForWords = false; // sent the audio, not yet told what was said
let misses = 0;

async function listen() {
  if (ears) return;
  const mine = (ears = createEars());
  waitingFor = 0;
  local.listening = true;
  local.problem = "";
  usedAt = Date.now();
  wake();
  // Wall clock as well as audio time, in case the mic goes silent on us
  talkTimer = setTimeout(() => finishUtterance(), MAX_TALK_MS);
  const ok = await bridge.audioControl(true).catch(() => false);
  if (!ok && ears === mine) endConversation("Microphone unavailable");
}

async function micOff() {
  clearTimeout(talkTimer);
  ears = null;
  local.listening = false;
  await bridge.audioControl(false).catch(() => {});
}

function startConversation() {
  alert = null;
  talking = true;
  misses = 0;
  return listen();
}

function endConversation(problem = "") {
  talking = false;
  waitingFor = 0;
  waitingForWords = false;
  if (problem) local.problem = problem; // otherwise the last reply stays up
  const off = ears ? micOff() : null;
  if (!asleep) wake();
  return off;
}

async function finishUtterance() {
  if (!ears) return;
  if (!ears.heardSpeech()) return endConversation();
  const audio = new Blob(ears.audio());
  waitingForWords = true;
  const off = micOff();
  draw();
  await off;
  try {
    const heard = await call("/glasses/audio", {
      body: audio,
      headers: {
        "content-type": "application/octet-stream",
        "x-showing": showing,
      },
    });
    misses = 0;
    waitingForWords = false;
    if (heard.end) return endConversation();
    if (talking && !ears) waitingFor = heard.turn;
    listenAgain(); // the answer may already be in
  } catch (e) {
    waitingForWords = false;
    if (e.status === 422 && talking && ++misses < MAX_MISSES) return listen();
    endConversation(e.status ? e.message : "Couldn't reach the Mac");
  }
}

function listenAgain() {
  if (talking && !ears && waitingFor && hub.done >= waitingFor) listen();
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
  // The host drops zero-valued fields, so a click can arrive with no eventType
  const type = input.eventType ?? Ev.CLICK_EVENT;
  if ([Ev.CLICK_EVENT, Ev.DOUBLE_CLICK_EVENT, Ev.LONG_PRESS_EVENT].includes(type)) wear.used();
  switch (type) {
    case Ev.IMU_DATA_REPORT: {
      const { x = 0, y = 0, z = 0 } = input.imuData ?? {};
      const lifted = look(x, y, z);
      if (!lifted || wear.off()) return;
      // Axes are undocumented; the numbers let us tune this from real use
      if (asleep) call("/glasses/look", { body: JSON.stringify(lifted) }).catch(() => {});
      return wake(true);
    }
    case Ev.CLICK_EVENT:
      if (ears) return finishUtterance();
      return startConversation();
    case Ev.LONG_PRESS_EVENT:
      return startConversation();
    case Ev.LONG_PRESS_RELEASE_EVENT:
      // Talked while holding: send now. Just held briefly: keep listening hands-free.
      return ears?.heardSpeech() ? finishUtterance() : undefined;
    case Ev.DOUBLE_CLICK_EVENT:
      if (talking) return endConversation();
      return bridge.shutDownPageContainer(1);
    case Ev.FOREGROUND_EXIT_EVENT: // the glasses' own menu closed; we're still up
      tiltOn = null; // it may have been switched off; the next tick puts it back
      return;
    case Ev.ABNORMAL_EXIT_EVENT:
    case Ev.SYSTEM_EXIT_EVENT:
      return endConversation(); // never leave the mic on behind another screen
  }
}

// ── Start ───────────────────────────────────────────────────────────────────

$("lens").prepend(mirror());
$("say").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  $("text").value = "";
  post("/glasses/say", { text });
});

sync(); // the phone page works even before the glasses connect
setInterval(tick, 1000);

const b = await waitForEvenAppBridge();
// The first page can't hold pictures, so start blank and let draw() build the real one
const result = await b.createStartUpPageContainer({
  containerTotalNum: 1,
  textObject: PAGES.blank.texts.map((t) => ({ ...t, content: " " })),
});
if (result !== 0) console.error(`lens page was not created: ${result}`);
shown = { page: "blank", texts: { blank: " " }, tiles: [] };
bridge = b;
b.onEvenHubEvent(onEvent);
let glassesSn = "";
b.onDeviceStatusChanged((s) => {
  if (!glassesSn || !s.sn || s.sn === glassesSn) wear.update(s); // a ring reports here too
});
b.getDeviceInfo().then((info) => {
  glassesSn = info?.sn ?? "";
  if (info?.status) wear.update(info.status);
}).catch(() => {});
draw();
