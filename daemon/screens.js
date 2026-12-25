/** What the agent can put on the lens: validation, plain-text versions, and HTML rendering. */

import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import crypto from "node:crypto";
import { amount, clock, setLoad } from "../glasses/view.js";

const MAX_ITEMS = 50;
const MAX_POINTS = 40;
const MAX_STAY_S = 3600;
const MAX_REST_S = 600;
const MAX_HTML = 40_000;
const PICTURE = { width: 576, height: 228 };
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const MAX_CONFIRM = 1500;
const CHARTS = ["line", "bar", "stacked", "donut", "ranked"];
const MOST_SERIES = { line: 3, bar: 2, stacked: 3 };
const MOST_GROUPS = { line: MAX_POINTS, bar: 7, stacked: 12 };
const HALVES = ["stat", "chart", "goal"]; // what can share the lens with another

const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function need(v, what) {
  if (!v) throw new Error(`${what} is required`);
  return v;
}

function list(v, what, max) {
  if (!Array.isArray(v) || !v.length) throw new Error(`${what} must be a non-empty array`);
  if (v.length > max) throw new Error(`at most ${max} ${what}`);
  return v;
}

/** "14:30" today, or anything Date can parse. */
function time(v, now) {
  const hm = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? "").trim());
  const ms = hm ? new Date(now).setHours(+hm[1], +hm[2], 0, 0) : Date.parse(v);
  if (!Number.isFinite(ms)) throw new Error(`can't read the time "${v}"; use HH:MM (24-hour) or ISO`);
  return ms;
}

const finite = (v) => typeof v === "number" && Number.isFinite(v);

/** Two or three named series over the same labels. */
function several(r, chart) {
  const most = MOST_SERIES[chart];
  if (!most) throw new Error(`${chart} takes points, not series`);
  if (r.previous) throw new Error("use series or previous, not both");
  const labels = list(r.labels, "labels", MOST_GROUPS[chart]).map((l) => line(l, 12));
  const series = list(r.series, "series", most).map((s, i) => {
    const name = need(line(s?.name, 16), `name for series ${i + 1}`);
    const values = list(s.values, `values for ${name}`, labels.length);
    if (!values.every(finite)) throw new Error(`values for ${name} must be numbers`);
    // A line can stop early, at today; a bar can't
    if (chart !== "line" && values.length !== labels.length) throw new Error(`${name} needs ${labels.length} values, one per label`);
    if (chart === "stacked" && values.some((v) => v < 0)) throw new Error("stacked can't show negative numbers; use bar");
    return { name, values };
  });
  if (series.length < 2) throw new Error("series needs at least two; use points for one");
  return { labels, series };
}

const KINDS = {
  text: (r) => ({ body: need(String(r.body ?? "").trim().slice(0, 4000), "body") }),
  list(r) {
    const ids = new Set();
    const items = list(r.items, "items", MAX_ITEMS).map((it, i) => {
      const id = String(it?.id ?? i + 1);
      const text = need(line(it?.text, 200), `text for item ${i + 1}`);
      if (ids.has(id)) throw new Error(`duplicate item id "${id}"`);
      ids.add(id);
      return typeof it.done === "boolean" ? { id, text, done: it.done } : { id, text };
    });
    return { items };
  },
  stat: (r) => ({ value: need(line(r.value, 16), "value"), unit: line(r.unit, 24), detail: line(r.detail, 80) }),
  // Filled in from the forecast, never by the agent
  weather({ now, feels, high, low, sky, hours, headline }) {
    if (![now, feels, high, low].every(finite) || !hours?.length) throw new Error("no forecast");
    return { now, feels, high, low, sky, hours, headline };
  },
  review(r) {
    const lines = (v, what) => (v ?? []).map((t, i) => need(line(t, 160), `${what} ${i + 1}`));
    const [needs, rest] = [lines(r.needs, "needs item"), lines(r.rest, "rest item")];
    if (!needs.length && !rest.length) throw new Error("a review needs at least one item");
    if (needs.length + rest.length > MAX_ITEMS) throw new Error(`at most ${MAX_ITEMS} items`);
    return { needs, rest };
  },
  stats: (r) => {
    const stats = list(r.stats, "stats", 4).map((s, i) => ({
      label: line(s?.label, 24), value: need(line(s?.value, 12), `value for stat ${i + 1}`), detail: line(s?.detail, 24),
    }));
    if (stats.length < 2) throw new Error("stats needs 2 to 4 numbers; use stat for one");
    return { stats };
  },
  goal(r) {
    if (typeof r.percent !== "number" || !(r.percent >= 0)) throw new Error("percent must be a number, 0 or more");
    return { percent: r.percent, value: line(r.value, 16), unit: line(r.unit, 24), detail: line(r.detail, 60) };
  },
  steps(r) {
    const steps = list(r.steps, "steps", 30).map((s, i) => need(line(s, 200), `step ${i + 1}`));
    if (r.step !== undefined && !(Number.isInteger(r.step) && r.step >= 1 && r.step <= steps.length)) throw new Error(`step must be 1 to ${steps.length}`);
    return { steps, ...(r.step ? { page: r.step - 1 } : {}) };
  },
  sets(r, now, same) {
    const exercises = list(r.exercises, "exercises", 2).map((e, i) => ({
      name: need(line(e?.name, 40), `name for exercise ${i + 1}`), weight: line(e.weight, 10),
      reps: need(line(e.reps, 10), `reps for exercise ${i + 1}`), last: line(e.last, 40),
    }));
    const { round, rounds, rest } = r;
    if (![round, rounds].every((n) => Number.isInteger(n) && n > 0 && n <= 20) || round > rounds) throw new Error("round and rounds must be whole numbers, e.g. round 2 of rounds 4");
    if (rest !== undefined && !(finite(rest) && rest >= 0 && rest <= MAX_REST_S)) throw new Error(`rest must be 0 to ${MAX_REST_S} seconds`);
    // Fixing a detail mid-rest doesn't restart the rest
    const still = rest === undefined && same?.round === round && same.exercises[0].name === exercises[0].name;
    const restUntil = rest ? now + rest * 1000 : still ? same.restUntil : null;
    return { exercises, round, rounds, next: line(r.next, 80), restUntil };
  },
  confirm(r) {
    const body = need(String(r.body ?? "").replace(/\r/g, "").replace(/[^\S\n]+/g, " ").trim(), "body");
    if (body.length > MAX_CONFIRM) throw new Error(`body is over ${MAX_CONFIRM} characters, too long to check on the lens`);
    return { body };
  },
  pair(r, now) {
    const half = (side) => {
      const kind = r[side]?.kind;
      if (!HALVES.includes(kind)) throw new Error(`${side} must be a ${HALVES.join(", ")}`);
      return { kind, title: line(r[side].title, 40), ...KINDS[kind](r[side], now) };
    };
    return { left: half("left"), right: half("right") };
  },
  chart(r) {
    const { chart } = r;
    if (!CHARTS.includes(chart)) throw new Error(`chart must be one of ${CHARTS.join(", ")}: line for change over time, bar for comparing, donut for shares of a whole, ranked for longer names`);
    const head = { chart, value: line(r.value, 16), unit: line(r.unit, 6), detail: line(r.detail, 60) };
    if (r.series || chart === "stacked") return { ...head, ...several(r, chart) };
    const points = list(r.points, "points", MAX_POINTS).map((p, i) => {
      if (!finite(p?.value)) throw new Error(`point ${i + 1} needs a number`);
      return { label: line(p.label, ["donut", "ranked"].includes(chart) ? 40 : 12), value: p.value };
    });
    if (["donut", "ranked"].includes(chart)) {
      if (points.some((p) => p.value < 0)) throw new Error(`${chart} can't show negative numbers; use bar`);
      if (!points.some((p) => p.value > 0)) throw new Error("every value is 0, so there's nothing to draw; just say so");
    }
    if (chart !== "line" || !r.previous) return { ...head, points };
    const previous = list(r.previous, "previous", MAX_POINTS);
    if (!previous.every(finite)) throw new Error("previous must be numbers");
    return { ...head, points, previous, previousLabel: line(r.previousLabel, 12) || "before" };
  },
  agenda(r, now) {
    const events = list(r.events, "events", MAX_ITEMS).map((e, i) => {
      const start = time(e?.start, now);
      const end = e.end ? time(e.end, now) : start + 30 * 60_000;
      if (end <= start) throw new Error(`event ${i + 1} ends before it starts`);
      return { title: need(line(e.title, 80), `title for event ${i + 1}`), start, end };
    });
    return { events: events.sort((a, b) => a.start - b.start) };
  },
  html(r) {
    const html = need(String(r.html ?? "").trim(), "html");
    if (html.length > MAX_HTML) throw new Error(`html is over ${MAX_HTML} characters`);
    return { html };
  },
};

/** Validate an agent-supplied screen. Throws with a message the agent can act on. */
export function normalizeScreen(raw, previous = null, now = Date.now()) {
  const kind = raw?.kind ?? (raw?.items?.length ? "list" : "text");
  if (!Object.hasOwn(KINDS, kind)) throw new Error(`unknown kind "${kind}"`);
  const title = line(raw.title, 60);
  // Updating the same screen keeps its settings unless told otherwise
  const same = previous && previous.kind === kind && previous.title === title ? previous : null;
  const stay = raw.stay ?? same?.stay;
  if (stay !== undefined && !(Number(stay) > 0)) throw new Error("stay must be a number of seconds");
  return {
    id: crypto.randomUUID(),
    kind,
    title,
    page: same?.page ?? 0,
    ...KINDS[kind](raw, now, same),
    ...(stay === undefined ? {} : { stay: Math.min(MAX_STAY_S, Math.max(5, Number(stay))) }),
    ongoing: Boolean(raw.ongoing ?? same?.ongoing ?? ["steps", "sets"].includes(kind)),
  };
}

const TEXT = {
  text: (s) => [s.body],
  list: (s) => s.items.map((it, i) => `${i + 1}. ${it.done === undefined ? "" : it.done ? "[x] " : "[ ] "}${it.text}`),
  stat: (s) => [[s.value, s.unit].filter(Boolean).join(" "), s.detail],
  weather: (s) => [
    `${s.now}° now, ${s.sky.toLowerCase()}, feels like ${s.feels}°. High ${s.high}°, low ${s.low}°.`, `${s.headline}.`,
    `By hour (24h): ${s.hours.map((h) => `${h.hour}: ${h.temp}°${h.chance ? ` ${h.chance}% ${h.snow ? "snow" : "rain"}` : ""}`).join(", ")}`,
  ],
  review: (s) => [
    ...s.needs.map((t, i) => `${i + 1}. ${t}`),
    s.rest.length && "Already handled or just to know:",
    ...s.rest.map((t, i) => `${s.needs.length + i + 1}. ${t}`),
  ],
  chart: (s) => [
    s.value, s.detail, s.points?.map((p) => `${p.label} ${amount(p.value, s.unit)}`.trim()).join(", "),
    ...(s.series ?? []).map(({ name, values }) => `${name}: ${values.map((v, i) => `${s.labels[i]} ${amount(v, s.unit)}`.trim()).join(", ")}`),
    s.previous && `${s.previousLabel}: ${s.previous.map((v) => amount(v, s.unit)).join(", ")}`,
  ],
  stats: (s) => s.stats.map((x) => [`${x.label}:`, x.value, x.detail && `(${x.detail})`].filter(Boolean).join(" ")),
  goal: (s) => [`${Math.round(s.percent)}%`, [s.value, s.unit].filter(Boolean).join(" "), s.detail],
  steps: (s) => s.steps.map((t, i) => `${i === (s.page || 0) ? "> " : ""}${i + 1}. ${t}`),
  sets: (s) => [
    `Round ${s.round} of ${s.rounds}${s.restUntil ? `, resting until ${new Date(s.restUntil).toLocaleTimeString("en-US")}` : ""}`,
    ...s.exercises.map((e) => `${e.name}: ${setLoad(e)}${e.last ? ` (last ${e.last})` : ""}`),
    s.next && `Next: ${s.next}`,
  ],
  confirm: (s) => [s.body],
  pair: (s) => [screenToText(s.left), screenToText(s.right)],
  agenda: (s) => s.events.map((e) => `${clock(e.start)} ${e.title}`),
  html: (s) => [s.html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600)],
};

/** The same screen as plain text, for "Hey Even" answers and prompts. */
export const screenToText = (s) => [s.title, ...TEXT[s.kind](s)].filter(Boolean).join("\n");

/**
 * Render agent-written HTML to a lens-sized PNG. The page gets no scripts, no
 * network and no local files, whatever the markup asks for.
 */
export function renderHtml(html, chrome = CHROME) {
  const dir = mkdtempSync(join(tmpdir(), "glasses-html-"));
  const page = join(dir, "page.html");
  const png = join(dir, "page.png");
  const { width, height } = PICTURE;
  const safe = html.replace(/<\/?(meta|base|link|script|iframe|object|embed|html|head|body|!doctype)\b[^>]*>/gi, "");
  writeFileSync(page, `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>*{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:#000;color:#fff;font:500 22px/1.25 "Avenir Next",system-ui,sans-serif}</style>
<body>${safe}</body>`);
  return new Promise((ok, fail) => {
    const child = spawn(chrome, [
      "--headless=new", `--user-data-dir=${join(dir, "profile")}`, "--no-first-run", "--disable-extensions",
      "--host-resolver-rules=MAP * ~NOTFOUND", "--hide-scrollbars", "--force-device-scale-factor=1",
      `--window-size=${width},${height}`, `--screenshot=${png}`, `file://${page}`,
    ], { stdio: "ignore" });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearInterval(ready);
      clearTimeout(limit);
      child.kill("SIGKILL");
      let image;
      try { image = readFileSync(png); } catch {}
      setTimeout(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }), 500).unref();
      image?.length ? ok(image) : fail(new Error(error || "couldn't render that HTML"));
    };
    // Chrome can linger after writing the picture; don't wait for it to exit
    const written = () => { try { return readFileSync(png).subarray(-8).includes("IEND"); } catch { return false; } };
    const ready = setInterval(() => written() && finish(), 60);
    const limit = setTimeout(() => finish("rendering timed out"), 12_000);
    child.on("error", (e) => finish(e.message));
    child.on("close", () => finish());
  });
}
