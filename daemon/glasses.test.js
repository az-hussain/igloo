import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGlasses, localCommand, doingLabel } from "./glasses.js";
import { createSpeech, pcmToWav, hintFrom, tidyHeard } from "./speech.js";
import { normalizeScreen, screenToText } from "./screens.js";
import { readTasks, tidyEvents, createHome } from "./home.js";
import { createEars } from "../glasses/ears.js";
import { createLook } from "../glasses/look.js";
import { createFlow } from "../glasses/flow.js";
import { createStill } from "../glasses/still.js";
import { tidyForecast, headline } from "./weather.js";
import { createAlerts } from "./alerts.js";
import { createWear } from "../glasses/wear.js";
import { recall, textPage, pageCount, agendaPage, strip, homeView, headsUp, dayLine, span, countdown, stepOf, confirmPage, amount, shares, alertLines, timerLabel, takeovers, setLoad, restLabel, inMeeting, chatStart, chatScreen } from "../glasses/view.js";

const open = [];
after(() => open.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function hub(runTurn, events = async () => [], igloo) {
  const g = createGlasses({
    igloo,
    config: { port: 0, token: "phone", agentToken: "agent", alertToken: "alerts", pressToken: "press", owner: "me" },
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
      headers: { authorization: `Bearer ${token}`, "x-showing": "screen" },
      body: body && JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  api.base = base;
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

test("a reply of any length sits under the screen; more scrolls on through both, back returns", async () => {
  const long = Array.from({ length: 90 }, (_, i) => `word${i}`).join(" ");
  const api = await hub(async (_p, api) => (await api("/glasses/screen", { title: "Ten", items: Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, text: `Item ${i}` })) }, "agent"), long));
  const now = async () => (await api("/glasses/state?rev=0")).data;
  const after = async (text) => (await api("/glasses/say", { text }), now());
  await api("/glasses/say", { text: "go" });
  let s = await settled(api);
  assert.equal(s.note, long, "nothing is lost");
  assert.equal(s.screen.title, "Ten");
  s = await after("more");
  assert.deepEqual([s.screen.page, s.chat, s.note], [1, null, long], "the rest of the screen first");
  s = await after("more");
  const { words, rest } = chatStart(long);
  assert.ok(words.endsWith(" ... more"));
  assert.equal(`${words.replace(" ... more", "")} ${rest}`.replace(/\s+/g, " "), long, "it carries on exactly where it was cut");
  assert.deepEqual([s.chat.text, s.chat.page], [rest, 0]);
  let seen = "";
  for (let page = 0; page < pageCount(chatScreen(s.chat)); page++) seen += ` ${textPage(chatScreen({ ...s.chat, page })).body}`;
  assert.equal(seen.replace(/\s+/g, " ").trim(), rest);
  for (let i = 0; i < 9; i++) s = await after("more");
  assert.equal(s.chat.page, pageCount(chatScreen(s.chat)) - 1, "stops at the end");
  for (let i = 0; i < pageCount(chatScreen(s.chat)); i++) await after("back");
  s = await now();
  assert.deepEqual([s.chat, s.screen.page], [null, 1]);
  s = await after("What did you say?");
  assert.deepEqual([s.chat.text, s.chat.page], [long, 0], "from the beginning");
  await api("/glasses/screen", LIST, "agent");
  assert.equal((await now()).chat, null);
  assert.equal((await after("chat")).chat.text, long, "even once it's gone from the bottom");
});

test("only the bare word opens the chat", () => {
  for (const t of ["Chat.", "chat", "what did you say?", "show me the chat"]) assert.equal(localCommand(t), "chat", t);
  for (const t of ["chat with Sam tomorrow", "what did you say to Sam", "reply yes"]) assert.equal(localCommand(t), null, t);
});

test("words carried on after a pause join the message", async () => {
  const api = await hub(async () => (await new Promise((r) => setTimeout(r, 60)), "ok"));
  assert.equal(strip({ thinking: true, heard: "one two" }).words, '"one two"');
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  const { words } = strip({ thinking: true, heard: long });
  assert.ok(words.startsWith("...") && words.endsWith('word39"'), "follows the end");
  assert.equal(words.split("\n").length, 2);
  assert.equal(strip({ thinking: true, heard: long, doing: "Checking your email" }).words.split("\n")[1], "Checking your email");
});

test("chat lines never overflow, whatever is said", () => {
  for (const t of ["x".repeat(300), "Hi.\n\nTwo\nThree\nFour", "a ".repeat(200), `https://${"y".repeat(90)} ok`, "Exactly " + "z".repeat(39)]) {
    const { words, rest } = chatStart(t);
    assert.ok(words.split("\n").length <= 2 && words.split("\n").every((l) => l.length <= 48), t);
    assert.equal((words.replace(/ \.\.\. more$/, "") + rest).replace(/\s/g, ""), t.replace(/\s/g, ""));
  }
  assert.deepEqual(chatStart("Two left."), { words: "Two left.", rest: "" });
});

test("the agent can go home and leave an alert, the phone can't", async () => {
  const api = await hub(async () => "ok");
  await api("/glasses/screen", LIST, "agent");
  assert.equal((await api("/glasses/home", {}, "phone")).status, 401);
  assert.equal((await api("/glasses/home", {}, "agent")).status, 200);
  await api("/glasses/nudge", { level: "needs", title: "Auth agent needs an answer" }, "agent");
  const { data } = await api("/glasses/state?rev=0");
  assert.equal(data.screen, null);
  assert.equal(data.alerts.waiting[0].title, "Auth agent needs an answer");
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
});

test("lists and long text page, and numbers carry on", () => {
  const items = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, text: `Item ${i + 1}`, done: i === 0 }));
  const p = textPage({ kind: "list", title: "Shop", items, page: 1 });
  assert.equal(p.title, "Shop   13 left   2/3");
  assert.match(p.body, /^7\. /);
  const words = "lorem ipsum ".repeat(60).trim();
  const text = { kind: "text", title: "", body: words };
  const all = Array.from({ length: pageCount(text) }, (_, page) => textPage({ ...text, page }).body);
  assert.equal(all.join(" ").replace(/\s+/g, " "), words);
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

const lifted = (v) => typeof v === "object";
test("look: a held lift counts once, a jolt or slow drift doesn't", () => {
  const look = createLook();
  const g = (deg, t) => lifted(look(Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180), t));
  let t = 0;
  const feedLook = (degs) => degs.map((d) => g(d, (t += 300)));
  assert.ok(feedLook([0, 0, 1, 40, 0, 0]).every((v) => !v));
  assert.equal(feedLook([19, 19, 19, 0, 0, 0, 0, 0, 0]).filter(Boolean).length, 0, "an accidental lift");
  assert.equal(feedLook([46, 46, 46, 46]).filter(Boolean).length, 1);
  assert.equal(feedLook([0, 0, 47, 47]).filter(Boolean).length, 1);
  feedLook([0]);
  assert.ok(feedLook(Array.from({ length: 200 }, (_, i) => i / 5)).every((v) => !v));
});

for (const pace of [300, 1000]) test(`look: readings from real wear wake on up, not on down or back to level, every ${pace}ms`, () => {
  const look = createLook();
  let t = 0;
  const hold = (v, n) => Array.from({ length: n }, () => lifted(look(...v, (t += pace)))).filter(Boolean).length;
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
  hold(desk, 20);
  assert.equal(hold([0.614, 0.735, 0.276], 5) + hold([0.69, 1.218, 0.219], 5), 0, "in a hand, on its side");
  assert.equal(hold([0.5, 0.1, -0.85], 5), 0, "upside down");
});

test("the strip's mark appears only when there's something to say", () => {
  assert.deepEqual(strip({}), { mark: " ", words: " " });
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
  assert.equal(feed(e, 20, 5000), "done@1500");
  const ms = e.audio().reduce((n, c) => n + c.byteLength, 0) / 32;
  assert.equal(ms, 500 + 800 + 600 + 500 + 1500); // leading silence trimmed to the pre-roll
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

test("put away: only the case counts, after a pause, and never from an empty report", () => {
  const w = createWear();
  const s = (o) => ({ connectType: "connected", batteryLevel: 80, isWearing: false, isInCase: false, isCharging: false, ...o });
  w.update(s({ isWearing: true }), 1000);
  w.update(s(), 2000);
  assert.equal(w.off(99_000), false, "worn, then not worn, means nothing");
  w.update(s({ batteryLevel: 0, isInCase: true }), 100_000);
  w.update(s({ connectType: "connecting", isInCase: true }), 100_000);
  assert.equal(w.off(200_000), false);
  w.update(s({ isInCase: true }), 200_000);
  assert.equal(w.off(205_000), false);
  w.update(s({ isInCase: true, batteryLevel: 79 }), 206_000);
  assert.equal(w.off(210_000), true, "a later report doesn't restart the wait");
  w.used();
  assert.equal(w.off(300_000), false, "a tap wins");
  w.update(s({ isInCase: true }), 300_000);
  w.update(s(), 311_000);
  assert.equal(w.off(311_000), false);
});

test("flow: a pause in the readings is described once it ends, and whether the phone caused it", () => {
  const f = createFlow(0);
  let t = 0;
  for (; t < 60_000; t += 500) assert.equal((f.tick(t), f.read(t)), null);
  for (; t < 90_000; t += 1000) f.tick(t);
  assert.deepEqual(f.read(t), { ms: 30_500, frozenMs: 1000 });
  assert.equal(f.read(t + 500), null);
  assert.equal(f.read(t + 600_000).frozenMs, 601_000);
});

test("look: a lift that ends a pause in the readings still wakes, even if the first one back is halfway up", () => {
  const at = (deg) => [Math.sin((deg * Math.PI) / 180), 0, Math.cos((deg * Math.PI) / 180)];
  for (const back of [[20, 45, 45], [45, 45]]) {
    const look = createLook();
    let t = 1000;
    for (; t < 20_000; t += 500) assert.equal(look(...at(0), t), false);
    t += 10 * 60_000;
    const seen = back.map((deg) => look(...at(deg), (t += 500)));
    assert.ok(seen.at(-1).swing > 25, JSON.stringify(seen));
  }
  // Coming back lower or level isn't a lift
  const look = createLook();
  look(...at(0), 1000);
  for (let t = 700_000; t < 710_000; t += 500) assert.equal(look(...at(-30), t), false);
});

test("installed from Even Hub, the app can call from its own origin, but only with the token", async () => {
  const g = createGlasses({ config: { port: 0, owner: "azhar", token: "t", agentToken: "a" }, runTurn: async () => "", textOwner() {}, recentTexts: async () => "", log() {} });
  await new Promise((ok) => g.server.listen(0, "127.0.0.1", ok));
  const at = `http://127.0.0.1:${g.server.address().port}/glasses/state?rev=0`;
  const asked = await fetch(at, { method: "OPTIONS" });
  assert.equal(asked.status, 204);
  assert.match(asked.headers.get("access-control-allow-headers"), /authorization.*x-showing.*x-chat.*x-more/);
  const refused = await fetch(at);
  assert.deepEqual([refused.status, refused.headers.get("access-control-allow-origin")], [401, "*"]);
  g.server.close();
});

test("battery reports are logged, and look up can be switched by voice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "igloo-"));
  mkdirSync(join(dir, "daemon"));
  const api = await hub(async () => "asked", undefined, dir);
  assert.equal((await api("/glasses/battery", { level: 80, worn: true, off: false, tilt: true, evil: "x", used: { reads: 12.2, all: 300.4, lit: 20, mic: 3, tilt: 300 } })).status, 200);
  const { at, ...entry } = JSON.parse(readFileSync(join(dir, "daemon/battery.log"), "utf8"));
  assert.deepEqual(entry, { level: 80, worn: true, off: false, tilt: true, reads: 12, allS: 300, litS: 20, micS: 3, tiltS: 300 });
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

test("ears: held, no pause ends it; let go, a pause does", () => {
  const e = createEars();
  e.hold(true);
  feed(e, 4000, 500);
  assert.equal(feed(e, 20, 60_000), null);
  e.hold(false);
  assert.equal(feed(e, 20, 5000), "done@1500");
});

test("still: put down after half an hour without moving, and a nudge undoes it", () => {
  const s = createStill();
  let t = 0;
  const lie = (ms, jitter = 0.01) => { for (const end = t + ms; t < end; t += 1000) s.read(0.1 + (t % 2000 ? jitter : 0), 0, 0.99, t); return s.putDown(); };
  assert.equal(s.putDown(), false);
  assert.equal(lie(40 * MIN, 0.05), false, "a head is never this still");
  assert.equal(lie(28 * MIN), false, "sitting quietly");
  assert.equal(lie(3 * MIN), true);
  s.touched(t);
  assert.equal(s.putDown(), false);
  lie(31 * MIN);
  s.read(0.3, 0, 0.9, t);
  assert.equal(s.putDown(), false);
});

test("a circle only ever means the mic is on", () => {
  for (const state of [{}, { note: "Hi" }, { thinking: true }, { offline: true }, { alerts: { needs: true, words: "x" } }])
    for (let f = 0; f < 4; f++) assert.ok(!/[●○]/.test(strip(state, f).mark), JSON.stringify(state));
  assert.equal(strip({ listening: true, thinking: true }).mark, "●");
});

test("alert lines: what needs them first, quiet ones under it, and how many more", () => {
  const a = (id, level, title, detail = "") => ({ id, level, title, detail });
  const one = alertLines({ waiting: [a(1, "needs", "igloo agent needs you", "Run the migration?"), a(2, "needs", "b"), a(3, "needs", "c")] });
  assert.equal(one.words, "igloo agent needs you   +2\nRun the migration?");
  const mixed = alertLines({ waiting: [a(1, "needs", "igloo agent needs you", "Run it?"), a(9, "fyi", "Build done")], reviews: [{ title: "Email review", needs: 3 }] });
  assert.equal(mixed.words, "igloo agent needs you: Run it?\nEmail review ready, 3 need you   +1");
  assert.deepEqual(mixed.seen, [], "the build line isn't up, so it hasn't been seen");
  const quiet = alertLines({ waiting: [a(9, "fyi", "Build done"), a(8, "fyi", "Rice timer done"), a(7, "fyi", "x")] });
  assert.deepEqual([quiet.needs, quiet.words, quiet.seen], [false, "Build done\nRice timer done   +1", [9, 8]]);
  assert.equal(alertLines({}).words, "");
  for (const l of alertLines({ waiting: [a(1, "needs", "t".repeat(60), "d".repeat(120)), a(2, "needs", "b")] }).words.split("\n")) assert.ok(l.length <= 52);
});

test("alerts: kept through a restart, one per key, cleared ones listed for a day", () => {
  const file = join(mkdtempSync(join(tmpdir(), "igloo-")), "alerts.json");
  let a = createAlerts({ file });
  a.add({ key: "agent:1", level: "needs", title: "Old question" });
  a.add({ key: "agent:1", level: "needs", title: "New question" });
  a.add({ level: "fyi", title: "Build done" });
  a = createAlerts({ file });
  assert.deepEqual(a.waiting().map((x) => x.title), ["New question", "Build done"]);
  a.seen(a.waiting().map((x) => x.id));
  assert.deepEqual(a.waiting().map((x) => x.title), ["New question"], "seeing it doesn't clear what needs them");
  assert.equal(a.clear((x) => x.key === "agent:1"), 1);
  assert.equal(a.waiting().length, 0);
  assert.equal(a.recent().length, 2);
  assert.throws(() => a.add({ level: "loud", title: "x" }), /level/);
});

test("timers: small while running, take over when done, text only if the lens didn't show it", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const texts = [];
  const a = createAlerts({ remind: (x) => texts.push(x) });
  a.startTimer("Rice", 8);
  assert.equal(timerLabel(a.forLens().timers, Date.now()), "Rice 8 min");
  assert.deepEqual(takeovers(null, a.forLens().timers, Date.now()), []);
  t.mock.timers.tick(7.5 * MIN);
  assert.equal(timerLabel(a.forLens().timers, Date.now()), "Rice 0:30");
  t.mock.timers.tick(MIN / 2);
  const [done] = takeovers(null, a.forLens().timers, Date.now());
  assert.equal(done.title, "Rice");
  assert.equal(a.waiting()[0].level, "fyi");
  a.confirm(done.key);
  t.mock.timers.tick(MIN / 2);
  assert.deepEqual(texts, []);
  a.dismiss(done.key);
  assert.deepEqual([a.waiting().length, a.forLens().timers.length], [0, 0]);
  a.startTimer("Tea", 1);
  t.mock.timers.tick(MIN);
  t.mock.timers.tick(10_000);
  assert.deepEqual(texts, ["Tea timer is done."]);
  a.startTimer("Eggs", 5);
  assert.equal(a.stopTimers(), 1);
  t.mock.timers.tick(10 * MIN);
  assert.equal(texts.length, 1);
});

test("a meeting wins over a finished timer, and long blocks don't count as meetings", () => {
  const now = Date.now();
  const home = { events: [{ title: "Sam", start: now + MIN, end: now + 31 * MIN }] };
  assert.deepEqual(takeovers(home, [{ id: "x", title: "Rice", endsAt: now - 1000 }], now).map((c) => c.kind), ["meeting", "timer"]);
  assert.equal(inMeeting(home, now + 2 * MIN), true);
  assert.equal(inMeeting({ events: [{ start: now - MIN, end: now + 300 * MIN }] }, now), false);
});

test("alerts by voice: list, clear by number, clear, what did I miss", async () => {
  let asked = 0;
  const api = await hub(async () => (asked++, "ok"));
  const put = (level, title) => api("/glasses/nudge", { level, title }, "agent");
  const after = async (text) => (await api("/glasses/say", { text }), (await api("/glasses/state?rev=0")).data);
  await put("needs", "One"); await put("needs", "Two"); await put("needs", "Three"); await put("fyi", "Quiet");
  let s = await after("Show alerts.");
  assert.deepEqual(s.screen.items.map((i) => i.text), ["Three", "Two", "One", "Quiet"]);
  s = await after("clear two");
  assert.deepEqual(s.alerts.waiting.map((a) => a.title), ["Three", "One", "Quiet"]);
  assert.deepEqual(s.screen.items.map((i) => i.text), ["Three", "One", "Quiet"], "the list follows");
  s = await after("clear that");
  assert.deepEqual(s.alerts.waiting.map((a) => a.title), ["One", "Quiet"]);
  s = await after("clear all");
  assert.equal(s.alerts.waiting.length, 0);
  s = await after("What did I miss?");
  assert.equal(s.screen.items.length, 4);
  assert.equal(asked, 0);
  await after("clear my afternoon");
  await settled(api);
  assert.equal(asked, 1, "that one's for the agent");
});

test("reviews: quiet until asked for, needs first, numbering carries on, done from either side", async () => {
  const api = await hub(async (p) => (assert.match(p, /Email review/), "Sent both."));
  const needs = ["Sam: lunch Friday?", "Rippling: approve payroll by 5pm", "Dana wants the deck. " + "long ".repeat(25)];
  await api("/glasses/review", { title: "Email review", needs, rest: Array.from({ length: 12 }, (_, i) => `Newsletter ${i}`) }, "agent");
  let s = (await api("/glasses/state?rev=0")).data;
  assert.equal(s.screen, null);
  assert.deepEqual(s.alerts.reviews, [{ title: "Email review", needs: 3 }]);
  await api("/glasses/say", { text: "show the review" });
  s = (await api("/glasses/state?rev=0")).data;
  const all = Array.from({ length: pageCount(s.screen) }, (_, page) => textPage({ ...s.screen, page }));
  assert.match(all[0].title, /Email review   3 need you   1\//);
  assert.ok(all.every((p) => p.body.split("\n").length <= 6));
  assert.ok(all.some((p) => p.body.includes("4.  Newsletter 0") && p.title.includes("just to know")));
  assert.ok(all.some((p) => p.body.includes("15.  Newsletter 11")));
  await api("/glasses/page", { to: "next" });
  assert.equal((await api("/glasses/state?rev=0")).data.screen.page, 1);
  await api("/glasses/say", { text: "yes to one and two" });
  await settled(api);
  assert.equal((await api("/glasses/review-done", { title: "Email review" }, "agent")).status, 200);
  s = (await api("/glasses/state?rev=0")).data;
  assert.deepEqual([s.screen, s.alerts.reviews], [null, []]);
});

test("each secret opens only its own door", async () => {
  const api = await hub(async () => "ok");
  const press = async () => (await fetch(`${api.base}/glasses/press/press`)).text();
  assert.match(await press(), /isn't open/, "nothing to turn on");
  await api("/glasses/state?rev=0");
  assert.equal(await press(), "ok");
  assert.equal((await api("/glasses/state?rev=0")).data.presses, 1);
  assert.equal((await api("/glasses/press/phone", null, "")).status, 401);
  const alert = { key: "agent:1", level: "needs", title: "Needs you" };
  assert.equal((await api("/glasses/alert", alert, "agent")).status, 401);
  assert.equal((await api("/glasses/alert", alert, "alerts")).status, 200);
  assert.equal((await api("/glasses/state?rev=0")).data.alerts.waiting.length, 1);
  await api("/glasses/alert", { key: "agent:1", clear: true }, "alerts");
  assert.equal((await api("/glasses/state?rev=0")).data.alerts.waiting.length, 0);
  for (const path of ["/glasses/screen", "/glasses/say", "/glasses/review"]) assert.equal((await api(path, LIST, "alerts")).status, 401);
});

test("weather: rain lands in the hour it falls, at the city's own time", () => {
  const n = 14, t0 = Date.UTC(2026, 11, 24, 20) / 1000;
  const wetAt = (i) => i === 3 || i === 4;
  const f = tidyForecast("New York", {
    utc_offset_seconds: -18000,
    current: { temperature_2m: 40.6, apparent_temperature: 35.5, weather_code: 3, wind_speed_10m: 8 },
    daily: { temperature_2m_max: [44], temperature_2m_min: [31] },
    hourly: {
      time: Array.from({ length: n }, (_, i) => t0 + i * 3600), temperature_2m: Array(n).fill(40), snowfall: Array(n).fill(0),
      precipitation: Array.from({ length: n }, (_, i) => (wetAt(i) ? 1 : 0)), precipitation_probability: Array.from({ length: n }, (_, i) => (wetAt(i) ? 80 : 10)),
    },
  }, true);
  assert.deepEqual([f.now, f.sky, f.hours[0].hour, f.hours.length], [41, "Cloudy", 15, 13]);
  assert.equal(f.headline, "Rain from 5pm, dry by 7pm");
  assert.match(screenToText(normalizeScreen({ kind: "weather", ...f })), /17: 40° 80% rain/);
  const h = (chances, snow = false) => chances.map((chance, i) => ({ hour: (22 + i) % 24, chance, snow }));
  assert.equal(headline(h([80, 0]), 5, "mph"), "Rain until 11pm");
  assert.equal(headline(h([80, 0, 80]), 5, "mph"), "Rain until 11pm, back at 12am");
  assert.equal(headline(h([0, 80, 0, 80]), 5, "mph"), "Rain from 11pm to 12am, back at 1am");
  assert.equal(headline(h([80, 80], true), 5, "mph"), "Snow for the next 12 hours");
  assert.equal(headline(h([10, 0]), 25, "mph"), "Dry, but windy: 25 mph");
  assert.throws(() => normalizeScreen({ kind: "weather", now: 4 }), /no forecast/);
});

test("every file the lens app loads is one the server sends", () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), "utf-8");
  const served = /\["app", ([^\]]*)\]/.exec(read("./glasses.js"))[1];
  const todo = ["app"];
  for (const f of todo) {
    for (const [, name] of read(`../glasses/${f}.js`).matchAll(/from "\.\/(\w+)\.js"/g)) if (!todo.includes(name)) todo.push(name);
  }
  assert.deepEqual(todo.slice(1).filter((f) => !served.includes(`"${f}"`)), []);
});

test("speech: the hint is the names in their titles, short; a hint read back isn't something they said", () => {
  assert.equal(hintFrom(["Otis", "File the Acme papers with Sam Lee", "Otis"]), "Hey Atlas, this is about Otis, File, Acme, Sam Lee.");
  assert.equal(hintFrom(["buy milk"]), "");
  assert.ok(hintFrom(Array.from({ length: 200 }, (_, i) => `Meeting${i}`)).length < 540);
  const hint = hintFrom(["Otis", "Acme", "Sam Lee", "Design Review", "Rivertown"]);
  assert.equal(tidyHeard(" Otis, Acme, Sam Lee, Design Review, Rivertown.", hint), "");
  assert.equal(tidyHeard("Design review", hint), "Design review");
  for (const none of ["[BLANK_AUDIO] (wind)", ".", " you", "You."]) assert.equal(tidyHeard(none, hint), "");
});

test("speech: one server is kept loaded; until it's up, or if it dies, the command line does it; it ends with us", async () => {
  const dir = mkdtempSync(join(tmpdir(), "speech-"));
  const script = (name, body) => (writeFileSync(join(dir, name), `#!${process.execPath}\n${body}`, { mode: 0o755 }), join(dir, name));
  const command = script("cli", 'console.log("from the command line")');
  const serverCommand = script("server", `
    require("fs").appendFileSync(${JSON.stringify(join(dir, "pids"))}, process.pid + " ");
    const port = process.argv[process.argv.indexOf("--port") + 1];
    require("http").createServer((q, s) => { q.resume(); q.on("end", () => s.end('{"text":"from the server"}')); }).listen(port, "127.0.0.1");`);
  const speech = createSpeech({ model: "m", command, serverCommand });
  const pids = () => readFileSync(join(dir, "pids"), "utf8").trim().split(" ").map(Number);
  const alive = (pid) => { try { return process.kill(pid, 0); } catch { return false; } };
  const starting = speech.start();
  assert.equal(await speech.transcribe(Buffer.alloc(3200)), "from the command line");
  await starting;
  assert.equal(await speech.transcribe(Buffer.alloc(3200)), "from the server");
  assert.equal(pids().length, 1);
  process.kill(pids()[0]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(await speech.transcribe(Buffer.alloc(3200)), "from the command line");
  speech.stop();

  const other = createSpeech({ model: "m", command, serverCommand });
  await other.start();
  const pid = pids().at(-1);
  assert.ok(alive(pid));
  other.stop();
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(!alive(pid));
});

test("sets: a round to lift, rest that counts down once, and corrections that don't restart it", () => {
  const superset = [{ name: "Incline press", weight: "40", reps: "8", last: "40 × 5, 5, 8" }, { name: "Pull-ups", reps: "8" }];
  const raw = { kind: "sets", title: "Upper", exercises: superset, round: 2, rounds: 4, rest: 90, next: "Shoulder press + row" };
  const now = 1_000_000;
  const s = normalizeScreen(raw, null, now);
  assert.equal(s.ongoing, true);
  assert.match(screenToText(s), /Round 2 of 4, resting until .*\nIncline press: 40 × 8 \(last 40 × 5, 5, 8\)\nPull-ups: 8 reps\nNext: Shoulder press \+ row/);
  assert.equal(restLabel(s, now), "Rest 1:30");
  assert.equal(restLabel(s, now + 90_000), "Go");
  assert.equal(restLabel(s, now + 121_000), "Round 2 of 4");
  const { rest, ...fix } = raw;
  assert.equal(normalizeScreen(fix, s, now + 5000).restUntil, s.restUntil);
  assert.equal(normalizeScreen({ ...fix, round: 3 }, s, now + 5000).restUntil, null);
  assert.equal(normalizeScreen({ ...raw, rest: 0 }, s, now).restUntil, null);
  assert.equal(setLoad({ weight: "", reps: "60s" }), "60s");
  const bad = (more, why) => assert.throws(() => normalizeScreen({ ...raw, ...more }), why);
  bad({ round: 5 }, /round/); bad({ rounds: undefined }, /round/); bad({ rest: 9000 }, /rest/);
  bad({ exercises: [...superset, superset[0]] }, /at most 2/); bad({ exercises: [{ name: "Row" }] }, /reps/);
});
