import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGlasses, localCommand, doingLabel, pcmToWav } from "./glasses.js";
import { normalizeScreen, screenToText } from "./screens.js";
import { readTasks, tidyEvents, createHome } from "./home.js";
import { createEars } from "../glasses/ears.js";
import { createLook } from "../glasses/look.js";
import { createWear } from "../glasses/wear.js";
import { recall, textPage, pageCount, agendaPage, strip, homeView, headsUp, dayLine, span, countdown, stepOf, confirmPage, amount, shares } from "../glasses/view.js";

const open = [];
after(() => open.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function hub(runTurn, events = async () => [], igloo) {
  const g = createGlasses({
    igloo,
    config: { port: 0, token: "phone", agentToken: "agent", owner: "me" },
    codeDir: new URL("..", import.meta.url).pathname,
    runTurn: (p, onTool) => runTurn(p, api, onTool),
    events,
    textOwner: () => {},
    recentTexts: async () => "",
    log: () => {},
  });
  g.server.listen(0, "127.0.0.1");
  await once(g.server, "listening");
  open.push(g.server);
  const base = `http://127.0.0.1:${g.server.address().port}`;
  const api = async (path, body, token = "phone") => {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  return api;
}

const LIST = { title: "Today", items: [{ id: "a", text: "Milk", done: false }, { id: "b", text: "Eggs", done: false }] };
const say = (text) => ({ model: "openclaw", messages: [{ role: "user", content: text }] });

async function settled(api) {
  for (let i = 0; i < 100; i++) {
    const { data } = await api("/glasses/state?rev=0");
    if (!data.thinking) return data;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("never settled");
}

test("rejects missing, wrong and mismatched tokens", async () => {
  const api = await hub(async () => "hi");
  assert.equal((await api("/v1/models", null, "nope")).status, 401);
  assert.equal((await api("/glasses/state?rev=0", null, "agent")).status, 401);
  assert.equal((await api("/glasses/screen", LIST, "phone")).status, 401);
  assert.equal((await api("/v1/models")).status, 200);
});

test("Hey Even gets the reply plus the screen the agent put up", async () => {
  const api = await hub(async (_p, api) => {
    await api("/glasses/screen", LIST, "agent");
    return "Here you go.";
  });
  const { data } = await api("/v1/chat/completions", say("show my list"));
  assert.equal(data.choices[0].message.content, "Here you go.\n\nToday\n1. [ ] Milk\n2. [ ] Eggs");
});

test("the agent is told what is showing, home or its own screen", async () => {
  let prompt;
  const start = Date.now() + 3_600_000;
  const api = await hub(async (p) => ((prompt = p), "ok"), async () => [{ title: "Board prep", start, end: start + 1 }]);
  await api("/glasses/state?rev=0");
  await new Promise((r) => setTimeout(r, 30));
  await api("/glasses/say", { text: "what's next" });
  await settled(api);
  assert.match(prompt, /home screen is up.*Board prep/);
  await api("/glasses/screen", LIST, "agent");
  await api("/glasses/say", { text: "mark the second one done" });
  await settled(api);
  assert.match(prompt, /On the main screen right now, a list screen:\nToday\n1\. \[ \] Milk\n2\. \[ \] Eggs/);
});

test("what they said and what the agent is doing show while it works", async () => {
  let finish;
  const api = await hub((_p, _api, onTool) => (onTool("mcp__claude_ai_Superhuman_Mail__list_calendar_events"), new Promise((ok) => (finish = ok))));
  await api("/glasses/say", { text: "am I free at three" });
  await new Promise((r) => setTimeout(r, 30));
  const { data } = await api("/glasses/state?rev=0");
  assert.deepEqual([data.heard, data.doing, data.thinking], ["am I free at three", "Checking your calendar", true]);
  finish("Yes.");
  assert.equal((await settled(api)).note, "Yes.");
});

test("simple phrases are handled without the agent", async () => {
  let asked = 0;
  const api = await hub(async () => (asked++, "ok"));
  const items = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, text: `Item ${i + 1}`, done: false }));
  await api("/glasses/screen", { title: "Long", items }, "agent");
  const after = async (text) => (await api("/glasses/say", { text }), (await api("/glasses/state?rev=0")).data);
  assert.equal((await after("More.")).screen.page, 1);
  assert.equal((await after("next page")).screen.page, 2);
  assert.equal((await after("more")).screen.page, 2);
  assert.equal((await after("Go back")).screen.page, 1);
  await api("/glasses/screen", { title: "Long", items }, "agent");
  assert.equal((await api("/glasses/state?rev=0")).data.screen.page, 1); // an update stays on their page
  assert.equal((await after("Keep this up.")).keep, true);
  const before = (await api("/glasses/state?rev=0")).data.hides;
  const hidden = await after("hide this");
  assert.deepEqual([hidden.screen, hidden.keep, hidden.hides], [null, false, before + 1]);
  assert.equal(asked, 0);
  await after("more"); // nothing to page through, so it's a real request
  assert.equal(asked, 1);
});

test("local phrases match whole sentences only", () => {
  for (const [said, want] of [
    ["Go home.", "home"], ["Atlas, take me home please", "home"], ["home screen", "home"], ["Hide this.", "hide"],
    ["leave it on", "keep"], ["Stay awake", "keep"], ["show me more", "next"], ["Back.", "back"],
    ["hide the finished ones", null], ["when do I get home", null], ["show me more restaurants", null], ["keep this up to date", null],
  ]) assert.equal(localCommand(said), want, said);
});

test("a waiting poll wakes when the screen changes", async () => {
  const api = await hub(async () => "ok");
  await api("/glasses/state?rev=0");
  await new Promise((r) => setTimeout(r, 30)); // the first calendar load wakes polls too
  const { rev } = (await api("/glasses/state?rev=0")).data;
  const waiting = api(`/glasses/state?rev=${rev}`);
  await new Promise((r) => setTimeout(r, 30));
  await api("/glasses/screen", LIST, "agent");
  assert.equal((await waiting).data.screen.title, "Today");
});

test("a short reply keeps the list up; a long one replaces it", async () => {
  let reply = "Nope, all set.";
  const api = await hub(async () => reply);
  await api("/glasses/screen", LIST, "agent");
  await api("/glasses/say", { text: "anything else?" });
  let s = await settled(api);
  assert.equal(s.screen.title, "Today");
  assert.equal(s.note, reply);
  reply = "x".repeat(120);
  await api("/glasses/say", { text: "tell me about it" });
  s = await settled(api);
  assert.equal(s.screen.body, reply);
});

test("the agent can go home and nudge, the phone can't", async () => {
  const api = await hub(async () => "ok");
  await api("/glasses/screen", LIST, "agent");
  assert.equal((await api("/glasses/home", {}, "phone")).status, 401);
  assert.equal((await api("/glasses/home", {}, "agent")).status, 200);
  await api("/glasses/nudge", { text: "Auth agent needs an answer" }, "agent");
  const { data } = await api("/glasses/state?rev=0");
  assert.equal(data.screen, null);
  assert.equal(data.nudge.text, "Auth agent needs an answer");
});

test("bad screens are refused with a reason", () => {
  assert.throws(() => normalizeScreen({ title: "x" }), /body is required/);
  assert.throws(() => normalizeScreen({ items: [{ id: 1, text: "a" }, { id: 1, text: "b" }] }), /duplicate/);
  assert.throws(() => normalizeScreen({ kind: "constructor" }), /unknown kind/);
  assert.throws(() => normalizeScreen({ kind: "chart", chart: "bar", points: [{ label: "a", value: "9" }] }), /needs a number/);
  assert.throws(() => normalizeScreen({ kind: "agenda", events: [{ title: "x", start: "soon" }] }), /can't read the time/);
  assert.equal(screenToText(normalizeScreen({ title: "T", body: "B" })), "T\nB");
});

test("an updated screen keeps its settings; a different one doesn't", () => {
  const first = normalizeScreen({ ...LIST, ongoing: true, stay: 60 });
  const update = normalizeScreen(LIST, first);
  assert.deepEqual([update.ongoing, update.stay], [true, 60]);
  assert.equal(normalizeScreen({ ...LIST, ongoing: false }, first).ongoing, false);
  assert.equal(normalizeScreen({ ...LIST, title: "Other" }, first).ongoing, false);
});

const MIN = 60_000;
test("look up: recent screen, then home, unless it's still in use", () => {
  const now = Date.now();
  const at = (screen, asleepFor, unusedFor = asleepFor, keep = false) =>
    recall({ screen, keep, sleptAt: now - asleepFor * MIN, usedAt: now - unusedFor * MIN, now });
  const chart = { kind: "chart" };
  const list = { kind: "list", ongoing: true, items: [{ done: true }, { done: false }] };
  assert.equal(at(null, 1), "home");
  assert.equal(at(chart, 4), "screen");
  assert.equal(at(chart, 6), "home");
  assert.equal(at(chart, 600, 600, true), "screen");
  assert.equal(at(list, 90), "screen");
  assert.equal(at(list, 1, 121), "home");
  assert.equal(at({ ...list, items: [{ done: true }] }, 6), "home");
  assert.equal(at({ kind: "timer", endsAt: now + MIN }, 300), "screen");
  assert.equal(at({ kind: "timer", endsAt: now - MIN }, 300), "screen");
  assert.equal(at({ kind: "timer", endsAt: now - 6 * MIN }, 300), "home");
});

test("lists and long text page, and numbers carry on", () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, text: `Item ${i + 1}`, done: i === 0 }));
  const p = textPage({ kind: "list", title: "Shop", items, page: 1 });
  assert.equal(p.title, "Shop   13 left   2/3");
  assert.match(p.body, /^7\. /);
  const words = "lorem ipsum ".repeat(60).trim();
  const text = { kind: "text", title: "", body: words };
  const all = Array.from({ length: pageCount(text) }, (_, page) => textPage({ ...text, page }).body);
  assert.equal(all.join(" "), words);
});

const day = new Date(2026, 11, 23).getTime();
const at = (h) => day + h * 60 * MIN;
const ev = (h, len, title = "Mtg") => ({ title, start: at(h), end: at(h + len) });

test("home: fuse to the next meeting, through it, then the next day", () => {
  const events = [ev(10, 1, "Design"), ev(11.5, 0.5, "Sam"), ev(15, 0.5, "Board"), ev(24 + 9.25, 0.75, "Gym")];
  const home = { day: "2026-12-23", events, tasks: ["a", "b", "c"] };
  const pick = (h) => { const v = homeView(home, at(h)); return [v.hero, v.label, v.time, v.tasks.shown.length, v.bar.fuse]; };
  assert.deepEqual(pick(9.5), ["30 min", "Design", "9:30", 3, 90]);
  assert.deepEqual(pick(8), ["2h", "Design", "8:00", 3, 0]);
  assert.deepEqual(pick(9 + 56 / 60).slice(0, 4), ["4 min", "Design", "9:56", 0]);
  assert.deepEqual(pick(10.75), ["15 min", "left in Design", "10:45", 0, 135]);
  assert.deepEqual(pick(20), ["8:00", "Gym at 9:15", "", 3, null]);
  assert.equal(homeView(home, at(20)).bar.caption, "Tomorrow");
  assert.deepEqual(homeView(home, at(10.75)).bar.blocks.map((b) => [b.x, b.label]), [[210, "11:30"], [420, "3:00"]]);
  const many = homeView({ ...home, tasks: ["a", "b", "c", "d", "e"] }, at(9)).tasks;
  assert.deepEqual([many.shown.length, many.more], [2, 3]);
});

test("home: yesterday's tasks never show, and it copes with nothing", () => {
  assert.deepEqual(homeView({ day: "2026-12-22", events: [], tasks: ["old"] }, at(9)).tasks.shown, []);
  assert.equal(homeView({ day: "2026-12-23", events: [], tasks: [] }, at(9)).label, "Nothing coming up");
  assert.equal(homeView({ events: [], tasks: [], error: true }, at(9)).label, "Calendar unavailable");
  assert.equal(homeView(null, at(9)).hero, "9:00");
  const friday = homeView({ day: "2026-12-23", events: [ev(72 + 9, 1, "Sync")], tasks: [] }, at(18));
  assert.equal(friday.bar.caption, "Saturday");
});

test("home bar stays on the lens on packed and overlapping days", () => {
  const events = [ev(9, 2, "A"), ev(9.5, 0.5, "B"), ev(10.5, 1.5, "C"), ...Array.from({ length: 12 }, (_, i) => ev(12 + i * 0.5, 0.5))];
  for (let h = 8; h < 24; h += 0.05) {
    const { bar } = homeView({ day: "2026-12-23", events, tasks: [] }, at(h));
    for (const b of bar?.blocks ?? []) assert.ok(b.x >= 180 && b.w > 0 && b.x + b.w <= 545, `${h}: ${b.x}+${b.w}`);
  }
});

test("heads up: from two minutes before, together when two start at once", () => {
  const home = { events: [ev(10, 1, "Design"), ev(10, 0.5, "Sam"), ev(11, 1, "Later")] };
  assert.equal(headsUp(home, at(10) - 121_000), null);
  assert.equal(headsUp(home, at(10) - 120_000).title, "Design + Sam");
  assert.equal(headsUp(home, at(10)), null);
});

test("a warning the app doesn't confirm in time is texted, once", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: at(9.9) });
  for (const confirms of [false, true]) {
    const sent = [];
    const h = createHome({ connected: () => true, onChange() {}, remind: (e) => sent.push([e.title, e.start - Date.now()]), log() {}, events: async () => [ev(10.5, 1, "Design")] });
    await h.refresh();
    for (let i = 0; i < 700; i++) {
      t.mock.timers.tick(5000);
      const soon = headsUp(h.get(), Date.now());
      if (confirms && soon) h.warned(soon.key);
      await null;
    }
    h.stop();
    assert.deepEqual(sent, confirms ? [] : [["Design", 110_000]]);
    t.mock.timers.setTime(at(9.9));
  }
});

test("day line drops crowded times, never blocks, and grows for early or late meetings", () => {
  const packed = dayLine([ev(10, 0.5), ev(10.5, 0.25), ev(11, 1), ev(17, 0.5)], at(9.5), 544);
  assert.deepEqual(packed.blocks.map((b) => b.label), ["10:00", "", "11:00", "5:00"]);
  assert.deepEqual(packed.blocks.map((b) => b.tone), [2, 1, 1, 1]);
  const late = dayLine([ev(7, 1), ev(20, 1)], at(6), 544);
  assert.equal(late.now, null);
  assert.ok(late.blocks.every((b) => b.x >= 0 && b.x + b.w <= 544));
});

test("agenda pages start at what's next", () => {
  const events = Array.from({ length: 10 }, (_, i) => ev(9 + i, 0.5, `M${i}`));
  const rows = (page, now) => agendaPage({ kind: "agenda", events, page }, now).rows.map((e) => e.title);
  assert.deepEqual(rows(0, at(11.1)), ["M2", "M3", "M4", "M5"]);
  assert.deepEqual(rows(1, at(11.1)), ["M6", "M7", "M8", "M9"]);
  assert.deepEqual(rows(0, at(23)), ["M6", "M7", "M8", "M9"]);
});

test("another day's agenda isn't drawn as finished", () => {
  const events = [ev(33, 1), ev(39, 1)]; // tomorrow
  const line = dayLine(events, at(22), 544, events[0].start);
  assert.deepEqual(line.blocks.map((b) => [b.label, b.tone]), [["9:00", 2], ["3:00", 1]]);
  assert.equal(line.now, null);
});

test("times read naturally", () => {
  assert.deepEqual([span(0), span(MIN), span(60 * MIN), span(61 * MIN)], ["Now", "1 min", "1h", "1h 1m"]);
  assert.deepEqual([countdown(65_000, 0), countdown(3_605_000, 0), countdown(0, 9)], ["1:05", "1:00:05", "0:00"]);
});

test("tasks: only today's heading, in any reasonable form", () => {
  const md = [
    "### 2026-12-22", "- [ ] old", "### 2026-12-23", "- [ ] Send [[people/sam|Sam]] the **contract**", "  - [ ] a subtask", "- [x] done",
    "- plain bullet", "just a line", "", "1. numbered", "- [ ] Prep board — prep: https://x.y/z", "---", "### 2026-12-24", "- [ ] tomorrow", "### 2026-12-23", "- [ ] added later",
  ].join("\n");
  assert.deepEqual(readTasks(md, "2026-12-23"), ["Send Sam the contract", "plain bullet", "just a line", "numbered", "Prep board", "added later"]);
  assert.deepEqual(readTasks("", "2026-12-23"), []);
});

test("calendar: no all-day or declined events, and duplicates merge", () => {
  const e = (title, more) => ({ title, start: "2026-12-23T10:00:00-05:00", end: "2026-12-23T11:00:00-05:00", ...more });
  assert.deepEqual(tidyEvents([e("A"), e("A"), e("B", { my_status: "declined" }), e("C", { is_all_day: true })]).map((x) => x.title), ["A"]);
});

test("look: a held lift counts once, a jolt or slow drift doesn't", () => {
  const look = createLook();
  const g = (deg, t) => Boolean(look(Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180), t));
  let t = 0;
  const feedLook = (degs) => degs.map((d) => g(d, (t += 300)));
  assert.ok(feedLook([0, 0, 1, 25, 0, 0]).every((v) => !v));
  assert.equal(feedLook([22, 23, 23, 23, 23]).filter(Boolean).length, 1);
  assert.equal(feedLook([0, 0, 24, 24]).filter(Boolean).length, 1);
  feedLook([0]);
  assert.ok(feedLook(Array.from({ length: 200 }, (_, i) => i / 5)).every((v) => !v));
});

test("look: readings from real wear wake on up, not on down or back to level", () => {
  const look = createLook();
  let t = 0;
  const hold = (v, n) => Array.from({ length: n }, () => Boolean(look(...v, (t += 300)))).filter(Boolean).length;
  const desk = [-0.415, -0.103, 0.889];
  const phone = [-0.757, 0.02, 0.6];
  hold(desk, 20);
  assert.equal(hold(phone, 40), 0);
  assert.equal(hold([0, -0.1, 0.99], 10), 0); // head back to level
  hold(desk, 20);
  assert.equal(hold([0.475, -0.184, 0.855], 5), 1);
  hold(desk, 5);
  hold(phone, 5);
  assert.equal(hold([0.475, -0.184, 0.855], 5), 1); // straight from phone to looking up
});

test("the strip's mark appears only when there's something to say", () => {
  assert.deepEqual(strip({}), { mark: " ", words: " " });
  assert.equal(strip({ nudge: { text: "Hi" } }).words, "Hi");
  assert.equal(strip({ thinking: true, heard: "add milk", doing: "Saving that" }).words, '"add milk"\nSaving that');
  assert.equal(doingLabel("mcp__imsg__send_message"), "Sending a text");
  assert.equal(doingLabel("SomethingNew"), "Working on it");
});

test("the last reply stays visible while listening", () => {
  assert.equal(strip({ note: "Added.", listening: true }).words, "Added.");
  assert.equal(strip({ listening: true }).words, "Listening");
});

test("wav header matches the audio", () => {
  const wav = pcmToWav(Buffer.alloc(3200));
  assert.equal(wav.length, 3244);
  assert.equal(wav.readUInt32LE(40), 3200);
  assert.equal(wav.readUInt32LE(24), 16000);
});

const tone = (amp, ms = 100) => {
  const a = new Int16Array(ms * 16);
  for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin(i / 5);
  return new Uint8Array(a.buffer);
};
const feed = (ears, amp, ms) => {
  for (let t = 100; t <= ms; t += 100) {
    const v = ears.hear(tone(amp));
    if (v) return `${v}@${t}`;
  }
  return null;
};

test("ears: a pause ends an utterance, a short gap doesn't", () => {
  const e = createEars();
  assert.equal(feed(e, 20, 3000), null);
  assert.equal(feed(e, 4000, 800), null);
  assert.equal(feed(e, 20, 600), null);
  assert.equal(feed(e, 4000, 500), null);
  assert.equal(feed(e, 20, 5000), "done@1000");
  const ms = e.audio().reduce((n, c) => n + c.byteLength, 0) / 32;
  assert.equal(ms, 500 + 800 + 600 + 500 + 1000); // leading silence trimmed to the pre-roll
});

test("ears: silence, a bump and steady noise all time out as quiet", () => {
  assert.equal(feed(createEars(), 20, 20000), "quiet@10000");
  const bump = createEars();
  feed(bump, 20, 1000);
  feed(bump, 4000, 100);
  assert.match(feed(bump, 20, 20000), /^quiet/);
  const street = createEars();
  feed(street, 150, 1000);
  assert.match(feed(street, 300, 20000), /^quiet/);
});

test("off their face: only after a pause, only if worn has been reported, never from an empty report", () => {
  const w = createWear();
  const s = (o) => ({ connectType: "connected", batteryLevel: 80, isWearing: false, isInCase: false, isCharging: false, ...o });
  w.update(s(), 1000);
  assert.equal(w.off(99_000), false, "never said worn, so not worn means nothing");
  w.update(s({ isWearing: true }), 100_000);
  w.update(s({ batteryLevel: 0 }), 101_000);
  w.update(s({ connectType: "connecting" }), 101_000);
  assert.equal(w.off(200_000), false);
  w.update(s(), 200_000);
  assert.equal(w.off(205_000), false);
  w.update(s({ batteryLevel: 79 }), 206_000);
  assert.equal(w.off(210_000), true, "a later report doesn't restart the wait");
  w.used();
  w.update(s(), 211_000);
  assert.equal(w.off(300_000), false, "a tap wins");
  w.update(s({ isInCase: true }), 300_000);
  assert.equal(w.off(310_000), true);
  w.update(s({ isWearing: true }), 311_000);
  assert.equal(w.off(311_000), false);
});

test("battery reports are logged, and look up can be switched by voice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "igloo-"));
  mkdirSync(join(dir, "daemon"));
  const api = await hub(async () => "asked", undefined, dir);
  assert.equal((await api("/glasses/battery", { level: 80, worn: true, off: false, tilt: true, evil: "x", used: { all: 300.4, lit: 20, mic: 3, tilt: 300 } })).status, 200);
  const { at, ...entry } = JSON.parse(readFileSync(join(dir, "daemon/battery.log"), "utf8"));
  assert.deepEqual(entry, { level: 80, worn: true, off: false, tilt: true, allS: 300, litS: 20, micS: 3, tiltS: 300 });
  for (const [t, want] of [["Turn off look up.", "tilt off"], ["Turn look up on", "tilt on"], ["tilt off", "tilt off"], ["Turn on tilt detection", "tilt on"],
    ["look up the weather", null], ["look up", null], ["turn off the lights", null]]) assert.equal(localCommand(t), want, t);
  await api("/v1/chat/completions", say("turn off look up"));
  assert.equal((await api("/glasses/state?rev=0")).data.tilt, false);
});

test("steps: next and back move without the agent, and stop at the ends", async () => {
  let asked = 0;
  const api = await hub(async () => (asked++, "ok"));
  const steps = ["Chop onions", "Fry them", "Add tomatoes"];
  await api("/glasses/screen", { kind: "steps", title: "Karahi", steps }, "agent");
  const after = async (text) => (await api("/glasses/say", { text }), (await api("/glasses/state?rev=0")).data);
  assert.equal((await after("next step")).screen.page, 1);
  assert.equal((await after("Next.")).screen.page, 2);
  const end = await after("next one");
  assert.deepEqual([end.screen.page, end.note], [2, "That was the last step."]);
  assert.equal((await after("go back a step")).screen.page, 1);
  assert.equal((await after("previous step")).screen.page, 0);
  assert.equal(end.screen.ongoing, true, "comes back on every look up");
  await api("/glasses/screen", { kind: "steps", title: "Karahi", steps: [...steps, "Serve"], step: 4 }, "agent");
  assert.deepEqual(stepOf((await api("/glasses/state?rev=0")).data.screen), { at: 3, of: 4, now: "Serve", next: "" });
  assert.equal(asked, 0);
});

test("confirm shows every word, over pages if need be, and refuses what's too long", () => {
  for (const body of ["Running late.", "One two three four ".repeat(40), "Hi Sam,\n\nLine two\nLine three", "x".repeat(300)]) {
    const s = normalizeScreen({ kind: "confirm", title: "Text to Sam", body });
    const { pages } = confirmPage(s);
    const seen = Array.from({ length: pages }, (_, page) => confirmPage({ ...s, page }).lines).flat().join("");
    assert.equal(seen.replace(/\s/g, ""), body.replace(/\s/g, ""));
    assert.ok(screenToText(s).includes(s.body));
  }
  assert.throws(() => normalizeScreen({ kind: "confirm", title: "x", body: "y".repeat(1501) }), /too long/);
});

test("charts, numbers and pairs are checked", () => {
  const points = [{ label: "a", value: 1 }, { label: "b", value: 3 }];
  const bad = (raw, why) => assert.throws(() => normalizeScreen({ title: "T", ...raw }), why);
  bad({ kind: "chart", chart: "pie", points }, /must be one of/);
  bad({ kind: "chart", points }, /must be one of/);
  const two = [{ name: "Plan", values: [1, 2] }, { name: "Real", values: [2] }];
  const many = (chart, series, more = {}) => ({ kind: "chart", chart, labels: ["a", "b"], series, ...more });
  bad(many("bar", two), /Real needs 2 values/);
  bad(many("line", [two[0]]), /at least two/);
  bad(many("bar", [two[0], two[0], two[0]]), /at most 2 series/);
  bad(many("stacked", [two[0], { name: "x", values: [-1, 2] }]), /negative/);
  bad(many("stacked", undefined), /series/);
  bad(many("donut", two), /takes points/);
  bad(many("line", two, { previous: [1] }), /not both/);
  assert.equal(screenToText(normalizeScreen({ title: "T", ...many("line", two, { unit: "h" }) })), "T\nPlan: a 1h, b 2h\nReal: a 2h");
  bad({ kind: "chart", chart: "donut", points: [{ label: "a", value: 0 }] }, /nothing to draw/);
  bad({ kind: "chart", chart: "ranked", points: [{ label: "a", value: -1 }] }, /negative/);
  bad({ kind: "stats", stats: [{ label: "a", value: "1" }] }, /2 to 4/);
  bad({ kind: "goal" }, /percent/);
  bad({ kind: "steps", steps: ["a"], step: 2 }, /step must be/);
  bad({ kind: "pair", left: { kind: "stat", value: "1" }, right: { kind: "pair" } }, /right must be/);
  const pair = normalizeScreen({ kind: "pair", title: "Q4", left: { kind: "goal", title: "Target", percent: 72 }, right: { kind: "chart", chart: "line", title: "Weekly", points, unit: "$", previous: [2, 2] } });
  assert.equal(screenToText(pair), "Q4\nTarget\n72%\nWeekly\na $1, b $3\nbefore: $2, $2");
});

test("amounts read naturally and shares add up", () => {
  for (const [v, unit, want] of [[48200, "$", "$48.2k"], [12.5, "h", "12.5h"], [-1200, "$", "-$1200"], [1e6, "", "1M"], [999_960, "", "1M"], [0, "%", "0%"], [0.054, "", "0.05"]]) assert.equal(amount(v, unit), want);
  const { total, parts } = shares([1, 9, 2, 5, 3, 0, 4].map((value, i) => ({ label: `${i}`, value })), 5);
  assert.equal(total, 24);
  assert.deepEqual(parts.map((p) => p.value), [9, 5, 4, 3, 3]);
  assert.equal(parts.at(-1).label, "Other");
});
