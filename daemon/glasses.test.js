import { test, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createGlasses, normalizeScreen, screenToText, pcmToWav } from "./glasses.js";
import { createEars } from "../glasses/ears.js";
import { render, carryCursor, moveCursor, VISIBLE } from "../glasses/view.js";

const open = [];
after(() => open.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function hub(runTurn) {
  const g = createGlasses({
    config: { port: 0, token: "phone", agentToken: "agent", owner: "me" },
    codeDir: new URL("..", import.meta.url).pathname,
    runTurn: (p) => runTurn(p, api),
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

test("the agent is told what is on screen and highlighted", async () => {
  let prompt;
  const api = await hub(async (p) => ((prompt = p), "ok"));
  await api("/glasses/screen", LIST, "agent");
  await api("/glasses/say", { text: "mark this done", selected: "b" });
  await settled(api);
  assert.match(prompt, /2\. \[ \] Eggs\nHighlighted: Eggs/);
});

test("a tap ticks at once, and unticks if saving fails", async () => {
  let release;
  const api = await hub(() => new Promise((_, fail) => (release = () => fail(new Error("x")))));
  await api("/glasses/screen", LIST, "agent");
  const { screen } = (await api("/glasses/state?rev=0")).data;
  assert.equal((await api("/glasses/select", { screenId: screen.id, itemId: "a" })).status, 202);
  assert.equal((await api("/glasses/state?rev=0")).data.screen.items[0].done, true);
  release();
  const s = await settled(api);
  assert.equal(s.screen.items[0].done, false);
  assert.equal(s.note, "Couldn't save that.");
  assert.equal((await api("/glasses/select", { screenId: "old", itemId: "a" })).status, 409);
});

test("a waiting poll wakes when the screen changes", async () => {
  const api = await hub(async () => "ok");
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
  await api("/glasses/say", { text: "tell me more" });
  s = await settled(api);
  assert.equal(s.screen.body, reply);
});

test("bad screens are refused", () => {
  assert.throws(() => normalizeScreen({ title: "x" }), /items or a body/);
  assert.throws(() => normalizeScreen({ items: [{ id: 1, text: "a" }, { id: 1, text: "b" }] }), /duplicate/);
  assert.equal(screenToText(normalizeScreen({ title: "T", body: "B" })), "T\nB");
});

test("list view scrolls with the cursor and keeps the highlight on its item", () => {
  const screen = { title: "T", body: "", items: Array.from({ length: 20 }, (_, i) => ({ id: String(i), text: `Item ${i}` })) };
  const lines = render({ screen }, 15).body.split("\n");
  assert.equal(lines.length, VISIBLE);
  assert.equal(lines.filter((l) => l.startsWith("> ")).join(), "> 16. Item 15");
  assert.match(render({ screen }, 19).body, /> 20\. Item 19$/);
  assert.equal(carryCursor(screen, { items: screen.items.slice(5) }, 15), 10);
  assert.equal(carryCursor(screen, { items: [] }, 15), 0);
  assert.equal(moveCursor(0, -1, 3), 0);
});

test("the last reply stays visible while listening", () => {
  assert.equal(render({ screen: null, note: "Added.", listening: true }, 0).foot, "Added.\nListening...");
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
