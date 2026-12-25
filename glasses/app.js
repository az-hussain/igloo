import { waitForEvenAppBridge, OsEventTypeList as Ev } from "@evenrealities/even_hub_sdk";
import { recall, textPage, chatStart, chatScreen, strip, alertLines, takeovers, timerLabel, restLabel, inMeeting, DEFAULT_STAY_S } from "./view.js";
import { tiles, hasCorner, mirror, TILES, W, H } from "./draw.js";
import { createEars } from "./ears.js";
import { createFlow } from "./flow.js";
import { createLook } from "./look.js";
import { createStill } from "./still.js";
import { createWear } from "./wear.js";

// Installed from Even Hub, the page is on the phone and the Mac is elsewhere. Its
// token is never in the build: they paste it once and the Even app keeps it.
const host = document.querySelector('meta[name="host"]')?.content ?? "";
let token = new URLSearchParams(location.search).get("t") || "";
const MAX_TALK_MS = 120_000;
const DEAD_MIC_MS = 10_000;
const NOTE_KEPT_LIT_MS = 30_000; // on a screen that never goes dark
const REMARK_MS = 6000; // "Cleared." and the like
const CHAT_LIT_MS = 30_000; // a page of a reply
const NOTE_OVER_ALERT_MS = 10_000; // a reply gives way to something that needs them
const ALERT_MS = 10_000; // how long that shows over a screen that isn't home
const WORK_LIT_MS = 15_000; // work longer than this goes on in the dark
const DONE_TIMER_LIT_MS = 60_000;
const SEEN_S = 3;
const BATTERY_MS = 5 * 60_000;
const $ = (id) => document.getElementById(id);

// What the Mac last told us, plus what only this app knows
const hub = { screen: null, keep: false, note: "", noteId: 0, remark: false, chat: null, heard: "", doing: "", alerts: {}, home: null, thinking: false, done: 0, hides: 0, tilt: true, presses: 0 };
const local = { listening: false, offline: false, problem: "", hiddenNote: 0, hiddenChat: "", picture: null };
let bridge = null;

// ── Hub ─────────────────────────────────────────────────────────────────────

async function call(path, { body, headers = {}, method = "POST", timeout = 35_000, raw = false } = {}) {
  const res = await fetch(host + path, {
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
      if (e.status === 401) {
        local.problem = "Not paired: open Atlas on your phone";
        if (host) {
          draw();
          await askForToken();
          local.problem = "";
          continue;
        }
      }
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
    local.hiddenChat = s.chat?.id;
    return wake();
  }
  if (s.presses !== old.presses && s.pressAge < 10_000) press();
  if (s.hides !== old.hides) {
    clearCover();
    showing = "home";
    local.hiddenNote = s.noteId;
    return sleep();
  }
  if (s.thinking && !old.thinking) workSince ||= now;
  if (!s.thinking) workSince = 0;
  const known = new Set((old.alerts?.waiting ?? []).map((a) => a.id));
  if (needsThem().some((a) => !known.has(a.id))) needsDue = true;
  if (s.thinking || s.noteId !== old.noteId) usedAt = now;
  if (s.noteId !== old.noteId) {
    local.problem = "";
    noteAt = now;
    noteSeen = 0;
  }
  if (s.screen?.id !== old.screen?.id) {
    showing = s.screen ? "screen" : "home";
    usedAt = now;
    return wake();
  }
  const news = s.noteId !== old.noteId || s.keep !== old.keep || s.screen?.page !== old.screen?.page ||
    s.chat?.id !== old.chat?.id || s.chat?.page !== old.chat?.page;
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

/** What's in view, so "more" and "that one" mean what they're looking at. */
const inView = () => ({
  "x-showing": showing,
  "x-chat": chatOpen() ? "open" : noteUp() && chatStart(hub.note).rest ? "cut" : "none",
});

const post = (path, body) =>
  send(path, { body: JSON.stringify(body), headers: { "content-type": "application/json", ...inView() } });

// ── Awake or asleep ─────────────────────────────────────────────────────────
//
// Asleep, the app stays open behind a blank lens. A head lift, a touch or
// something new from the Mac wakes it.

let showing = "home"; // or "screen", the agent's
let asleep = false;
let awakeUntil = 0;
let sleptAt = 0;
let usedAt = 0; // last time they talked or the screen changed
let litAt = 0; // when the lens last came on
let glanced = false; // they looked or tapped, so what's up has been seen
let workSince = 0;

// A meeting two minutes out, or a finished timer, covers whatever is up, dark or
// not, until they touch or talk or it runs out
let cover = null;
const covered = new Set(); // keys already dealt with

// Something new that needs them lights the lens, once they're done talking
let needsDue = false;
let needsUntil = 0;
const needsThem = () => (hub.alerts?.waiting ?? []).filter((a) => a.level === "needs");
const onStrip = new Map(); // quiet alerts on the lens now, and for how many seconds

const stayMs = (screen) => (screen?.stay ?? DEFAULT_STAY_S) * 1000;
const busy = () => talking || local.listening || hub.thinking;
const noteUp = () => Boolean(hub.note) && hub.noteId !== local.hiddenNote;
const chatOpen = () => Boolean(hub.chat) && hub.chat.id !== local.hiddenChat;

function wake(looked = false) {
  const now = Date.now();
  if (wear.off(now)) return asleep ? undefined : sleep(); // nobody to see it
  if (asleep) {
    litAt = now;
    glanced = false;
    onStrip.clear();
    showing = recall({ ...hub, usedAt, sleptAt, now });
  }
  if (looked) glanced = true;
  asleep = false;
  awakeUntil = now + (chatOpen() ? CHAT_LIT_MS : showing === "screen" ? stayMs(hub.screen) : DEFAULT_STAY_S * 1000);
  draw();
}

let noteAt = 0;
let noteSeen = 0; // seconds it's been up with them looking
/** Also ends the conversation. If he's still working, the answer lights the lens, with the mic off until they tap. */
function sleep() {
  if (ears) micOff();
  talking = false;
  waitingFor = 0;
  const now = Date.now();
  const seen = glanced ? [...onStrip].filter(([, s]) => s >= SEEN_S).map(([id]) => id) : [];
  if (seen.length) call("/glasses/seen", { body: JSON.stringify({ ids: seen }) }).catch(() => {});
  onStrip.clear();
  if (hub.remark || noteSeen >= SEEN_S) local.hiddenNote = hub.noteId; // otherwise it waits for their next look
  local.hiddenChat = hub.chat?.id;
  local.problem = "";
  asleep = true;
  awakeUntil = needsUntil = 0;
  sleptAt = now;
  draw();
}

/** @returns whether there was something covering the lens */
function clearCover() {
  if (!cover) return false;
  covered.add(cover.key);
  if (cover.kind === "timer") call("/glasses/dismissed", { body: JSON.stringify({ key: cover.key }) }).catch(() => {});
  cover = null;
  return true;
}

function updateCover(now, off) {
  if (cover && now > cover.until) {
    covered.add(cover.key);
    cover = null;
    draw();
  }
  // In the case, leave it unconfirmed so the Mac sends a text instead
  if (off) return;
  const due = takeovers(hub.home, hub.alerts?.timers, now).find((t) => !covered.has(t.key));
  if (!due || due.key === cover?.key || (cover && cover.kind === "meeting")) return;
  cover = { ...due, since: now, until: due.kind === "meeting" ? due.start + 5000 : now + DONE_TIMER_LIT_MS };
  asleep ? wake() : draw();
}

function updateNeeds(now) {
  if (needsUntil && now > needsUntil) {
    needsUntil = 0;
    draw();
  }
  if (!needsDue || busy() || cover || (!asleep && noteUp())) return;
  needsDue = false;
  if (!needsThem().length || inMeeting(hub.home, now)) return;
  needsUntil = now + ALERT_MS;
  wake();
}

const REST_LATE_MS = 10_000;
let restedFor = null; // the set screen whose rest already lit the lens
/** Rest between sets is over: light the lens on the next set. */
function updateRest(now) {
  const { kind, id, restUntil } = hub.screen ?? {};
  if (kind !== "sets" || !restUntil || now < restUntil || restedFor === id) return;
  restedFor = id;
  if (now - restUntil > REST_LATE_MS || local.listening || cover) return;
  wake();
  if (asleep) return; // in the case
  showing = "screen";
  draw();
}

let lastTick = Date.now();
let lastLabel = "";
function tick() {
  const now = Date.now();
  const off = wear.off(now);
  power(now, off);
  updateCover(now, off);
  updateNeeds(now);
  updateRest(now);
  if (ears && now - heardAt > DEAD_MIC_MS) sendUtterance(); // the mic went silent on us
  if (busy()) noteAt = Math.max(noteAt, now - 5000); // don't pull a reply away mid-conversation
  const noteFor = hub.remark ? REMARK_MS : needsThem().length ? NOTE_OVER_ALERT_MS : hub.keep ? NOTE_KEPT_LIT_MS : Infinity;
  if (!asleep && noteUp() && now - Math.max(noteAt, litAt) > noteFor) {
    local.hiddenNote = hub.noteId;
    draw();
  }
  const newMinute = Math.floor(now / 60_000) !== Math.floor(lastTick / 60_000);
  lastTick = now;
  if (asleep) return;
  for (const [id, s] of onStrip) onStrip.set(id, s + 1);
  if (glanced && !cover && !working() && (noteUp() || chatOpen())) noteSeen++;
  if (cover) {
    awakeUntil = Math.max(awakeUntil, now + 2000);
    if (now - cover.since < 9000 || Math.floor(now / 10_000) !== Math.floor((now - 1000) / 10_000)) draw();
  }
  if (local.listening) awakeUntil = Math.max(awakeUntil, now + 10_000);
  if (workSince) awakeUntil = Math.max(awakeUntil, workSince + WORK_LIT_MS);
  if (now > awakeUntil && !hub.keep) return sleep();
  const label = timerLabel(hub.alerts?.timers, now) + (hub.screen?.kind === "sets" ? restLabel(hub.screen, now) : "");
  if (newMinute || working() || label !== lastLabel) draw();
  lastLabel = label;
}

// ── Power ───────────────────────────────────────────────────────────────────
//
// In the case the lens stays dark and tilt isn't read. Otherwise it's read about
// twice a second, faster for a moment to confirm a lift. Pausing it saved no
// battery and missed real looks, and the readings may help keep the app running
// with the phone locked. The battery level goes to the Mac with what was running since the last report, so drain can be compared.

const wear = createWear();
let look = createLook();
const still = createStill();
let flow = createFlow();
const SLOW = 500;
const QUICK = 200;
let tilt = null; // how often it's read, 0 when off; null: not known, ask again
let quickUntil = 0;
let settingTilt = false;
let wasOff = false;
let used = { lit: 0, mic: 0, tilt: 0, all: 0, reads: 0 }; // seconds, and tilt readings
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
  if (tilt) used.tilt += s;
  if (off && !wasOff) {
    cover = null;
    sleep();
  }
  wasOff = off;
  const allowed = !off && hub.tilt !== false;
  if (allowed && tilt && flow.stuck(now)) restartTilt();
  else setTilt(!allowed ? 0 : now < quickUntil ? QUICK : SLOW);
  reportBattery(now, off);
}

async function setTilt(pace) {
  if (!bridge || settingTilt || tilt === pace) return;
  settingTilt = true;
  if (await tell(bridge.imuControl(pace > 0, pace || SLOW))) {
    if (!tilt) look = createLook(); // the old resting tilt means nothing now
    if (tilt === 0) flow = createFlow(); // it was off on purpose
    tilt = pace;
  }
  settingTilt = false;
}

/** Readings stopped coming: switch them off, and the next tick puts them back on. */
async function restartTilt() {
  if (!bridge || settingTilt) return;
  settingTilt = true;
  await tell(bridge.imuControl(false, SLOW));
  tilt = null;
  settingTilt = false;
}

async function reportBattery(now, off) {
  const status = { ...wear.status(), off, tilt: hub.tilt !== false };
  const key = JSON.stringify(status);
  if (status.level === undefined || reporting || (key === reported && now - reportedAt < BATTERY_MS)) return;
  reporting = true;
  const sent = used;
  used = { lit: 0, mic: 0, tilt: 0, all: 0, reads: 0 };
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
  const chat = chatOpen();
  const home = !chat && (showing === "home" || !hub.screen);
  const timer = timerLabel(hub.alerts?.timers, now);
  const corner = !chat && hasCorner(home ? "home" : showing, hub.screen);
  const alerts = home ? alertLines(hub.alerts) : now < needsUntil ? alertLines({ waiting: needsThem() }) : null;
  const s = strip({
    note: local.problem || (!chat && noteUp() && hub.note) || "",
    // Until the Mac has the new words, heard and doing are still the last turn's
    ...(hub.thinking ? { heard: hub.heard, doing: hub.doing } : {}),
    thinking: working(), listening: local.listening, held: ears?.held(), offline: local.offline,
    alerts, timer: corner || cover ? "" : timer,
  }, Math.floor(now / 1000));
  const quiet = !cover && alerts && s.words === alerts.words ? alerts.seen : [];
  for (const id of onStrip.keys()) if (!quiet.includes(id) && onStrip.get(id) < SEEN_S) onStrip.delete(id);
  for (const id of quiet) if (!onStrip.has(id)) onStrip.set(id, 0);
  const texts = { mark: s.mark, words: s.words };
  if (!cover && chat) return { page: "text", texts: { ...textPage(chatScreen(hub.chat)), ...texts }, tiles: [] };
  if (!cover && !home && ["text", "list", "review"].includes(hub.screen.kind)) {
    return { page: "text", texts: { ...textPage(hub.screen), ...texts }, tiles: [] };
  }
  const blink = cover && now - cover.since < 8000 && Math.floor((now - cover.since) / 1000) % 2 === 1;
  const view = { showing: home ? "home" : showing, screen: hub.screen, home: hub.home, picture: local.picture, alert: cover, blink, timer: corner ? timer : "" };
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
      const up = cover;
      if (bridge) ok = await push(want);
      // Tell the Mac it's really on the lens of someone wearing it; otherwise it sends a text too
      if (bridge && ok && up && !up.confirmed && !dirty && !still.putDown()) {
        up.confirmed = true;
        call("/glasses/warned", { body: JSON.stringify({ key: up.key }) }).catch(() => (up.confirmed = false));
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
// after a stretch of quiet, a goodbye, or the lens going dark. The mic is only
// on while the lens shows the listening mark.
//
// After a pause sends what they said, the mic stays on a moment longer. If they
// weren't finished, the rest goes after it as part of the same request.

const MAX_MISSES = 2;
const TAIL_MS = 2500;
let ears = null; // non-null while the mic is on
let tail = false; // it's only on in case they weren't finished
let heardAt = 0; // last audio from the mic
let talkTimer = null;
let talking = false; // in a conversation
let waitingFor = 0; // turn whose answer reopens the mic
let sending = 0; // sent the audio, not yet told what was said
let misses = 0;
const STRAY_MS = 1500; // audio this long after the mic went off means it didn't
let offAt = 0;

const working = () => hub.thinking || sending > 0;

function newEars(opts) {
  clearTimeout(talkTimer);
  talkTimer = setTimeout(() => sendUtterance(), MAX_TALK_MS);
  heardAt = Date.now();
  return (ears = createEars(opts));
}

async function listen() {
  if (ears) return;
  const mine = newEars();
  tail = false;
  waitingFor = 0;
  local.listening = true;
  local.problem = "";
  usedAt = Date.now();
  wake(true);
  const ok = await bridge.audioControl(true).catch(() => false);
  if (!ok && ears === mine) endConversation("Microphone unavailable");
}

async function micOff() {
  clearTimeout(talkTimer);
  ears = null;
  local.listening = false;
  offAt = Date.now();
  await bridge.audioControl(false).catch(() => {});
}

/** The glasses missed being told to stop: tell them again. */
function strayAudio() {
  const now = Date.now();
  if (now - offAt < STRAY_MS) return;
  offAt = now;
  bridge.audioControl(false).catch(() => {});
}

function startConversation() {
  clearCover();
  talking = true;
  misses = 0;
  return listen();
}

function endConversation(problem = "") {
  talking = false;
  waitingFor = 0;
  if (problem) local.problem = problem; // otherwise the last reply stays up
  const off = ears ? micOff() : null;
  if (!asleep) wake();
  return off;
}

/** Turns an unused tail into an ordinary turn. @returns whether it did */
function freshen() {
  if (!tail || !ears || ears.heardSpeech()) return false;
  newEars();
  tail = false;
  waitingFor = 0;
  draw();
  return true;
}

/** They'd finished after all; wait for the answer. */
async function endTail() {
  const off = micOff();
  draw();
  await off;
  listenAgain();
}

/** @param paused a pause ended it, so they may not be finished */
async function sendUtterance(paused = false) {
  if (!ears) return;
  const more = tail;
  if (!ears.heardSpeech()) return more ? endTail() : endConversation();
  const audio = new Blob(ears.audio());
  sending++;
  workSince = Date.now();
  let off;
  if (paused) {
    newEars({ quietMs: TAIL_MS });
    tail = true;
  } else off = micOff();
  draw();
  await off;
  try {
    const heard = await call("/glasses/audio", {
      body: audio,
      headers: { "content-type": "application/octet-stream", ...inView(), ...(more ? { "x-more": "1" } : {}) },
    }).finally(() => sending--);
    misses = 0;
    if (heard.end) return endConversation();
    if (talking && (!ears || tail)) waitingFor = heard.turn;
    listenAgain(); // the answer may already be in
  } catch (e) {
    if (!hub.thinking) workSince = 0;
    if (more) return draw(); // the first part got through
    if (e.status === 422 && talking && ++misses < MAX_MISSES) return ears ? freshen() : listen();
    endConversation(e.status ? e.message : "Couldn't reach the Mac");
  }
}

function listenAgain() {
  if (talking && !ears && waitingFor && hub.done >= waitingFor) listen();
}

// ── Input ───────────────────────────────────────────────────────────────────

/** A tap, or the iPhone's button: talk, or send what's been said. */
function press() {
  if (!bridge) return;
  still.touched();
  return ears && !freshen() ? sendUtterance() : startConversation();
}

// Two taps a little too slow for the glasses to call a double-tap would close
// the mic and open it again, so they count as one here
const TWICE_MS = 700;
let tappedAt = 0;
let doubledAt = 0;
let micAtTap = 0; // when they last tapped with the mic on

function gesture(type) {
  const now = Date.now();
  if (type === Ev.DOUBLE_CLICK_EVENT) doubledAt = now;
  if (type !== Ev.CLICK_EVENT) return type;
  if (now - doubledAt < TWICE_MS) return null; // part of the double-tap just handled
  if (ears) micAtTap = now;
  const twice = now - tappedAt < TWICE_MS;
  tappedAt = twice ? 0 : now;
  if (twice) doubledAt = now;
  return twice ? Ev.DOUBLE_CLICK_EVENT : type;
}

/** Listening, it only stops that and leaves the screen up. Otherwise the lens goes dark. */
function doubleTap() {
  clearCover();
  // The first of two slow taps has already turned the mic off
  return ears || Date.now() - micAtTap < TWICE_MS ? endConversation() : sleep();
}

function onEvent(event) {
  if (event.audioEvent) {
    if (!ears) return strayAudio();
    heardAt = Date.now();
    const verdict = ears.hear(event.audioEvent.audioPcm);
    if (verdict === "done") sendUtterance(true);
    if (verdict === "quiet") tail ? endTail() : endConversation();
    return;
  }
  const input = event.sysEvent ?? event.textEvent;
  if (!input) return;
  // The host drops zero-valued fields, so a click can arrive with no eventType
  const type = gesture(input.eventType ?? Ev.CLICK_EVENT);
  if ([Ev.CLICK_EVENT, Ev.DOUBLE_CLICK_EVENT, Ev.LONG_PRESS_EVENT].includes(type)) {
    wear.used();
    still.touched();
  }
  switch (type) {
    case Ev.IMU_DATA_REPORT: {
      const { x = 0, y = 0, z = 0 } = input.imuData ?? {};
      used.reads++;
      still.read(x, y, z);
      const stall = flow.read();
      if (stall) call("/glasses/stall", { body: JSON.stringify(stall) }).catch(() => {});
      const lifted = look(x, y, z);
      if (!lifted || wear.off()) return;
      if (lifted === "maybe") {
        quickUntil = Date.now() + 2000;
        return setTilt(QUICK);
      }
      quickUntil = 0;
      // Axes are undocumented; the numbers let us tune this from real use
      if (asleep) call("/glasses/look", { body: JSON.stringify(lifted) }).catch(() => {});
      return wake(true);
    }
    case Ev.CLICK_EVENT:
      return clearCover() ? wake(true) : press();
    case Ev.DOUBLE_CLICK_EVENT:
      return doubleTap();
    case Ev.LONG_PRESS_EVENT:
      freshen();
      startConversation();
      return ears?.hold(true);
    case Ev.LONG_PRESS_RELEASE_EVENT:
      if (!ears?.held()) return;
      ears.hold(false);
      // Held only briefly: keep listening hands-free
      return ears.heardSpeech() ? sendUtterance() : draw();
    case Ev.SCROLL_TOP_EVENT:
    case Ev.SCROLL_BOTTOM_EVENT:
      if (asleep || cover) return;
      return post("/glasses/page", { to: type === Ev.SCROLL_TOP_EVENT ? "back" : "next" });
    case Ev.FOREGROUND_EXIT_EVENT: // the glasses' own menu closed; we're still up
      tilt = null; // it may have been switched off; the next tick puts it back
      return;
    case Ev.ABNORMAL_EXIT_EVENT:
    case Ev.SYSTEM_EXIT_EVENT:
      return endConversation(); // never leave the mic on behind another screen
  }
}

// ── Pairing ─────────────────────────────────────────────────────────────────

const TOKEN_KEY = "token";

/** Ask on the phone until a pasted token works. The whole app address is fine too. */
function askForToken() {
  $("pair").hidden = false;
  $("say").hidden = true;
  return new Promise((done) => {
    $("pair").onsubmit = async (e) => {
      e.preventDefault();
      const pasted = $("token").value.trim();
      token = /[?&]t=([^&#]+)/.exec(pasted)?.[1] ?? pasted;
      $("pairing").textContent = "Checking…";
      try {
        await call("/glasses/state?rev=0", { method: "GET" });
      } catch (err) {
        $("pairing").textContent = err.status === 401 ? "That isn't the right code." : "Couldn't reach the Mac.";
        return;
      }
      const kept = await bridge.setLocalStorage(TOKEN_KEY, token).catch(() => false);
      if (!kept) console.error("token was not saved; it will be asked for again");
      $("token").value = $("pairing").textContent = "";
      $("pair").hidden = true;
      $("say").hidden = false;
      done();
    };
  });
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

if (!host) sync(); // the phone page works even before the glasses connect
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
if (host) {
  token = (await b.getLocalStorage(TOKEN_KEY).catch(() => "")) || "";
  sync();
}
let glassesSn = "";
b.onDeviceStatusChanged((s) => {
  if (!glassesSn || !s.sn || s.sn === glassesSn) wear.update(s); // a ring reports here too
});
b.getDeviceInfo().then((info) => {
  glassesSn = info?.sn ?? "";
  if (info?.status) wear.update(info.status);
}).catch(() => {});
draw();
