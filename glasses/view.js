/** Pure view logic: data in, what to show out. No SDK, canvas or timers, so it runs in tests and on the Mac. */

export const PAGE_ITEMS = 6;
const PAGE_LINES = 6;
const LINE = 46;
const CHAT_LINE = 48; // two of these fit beside the mark
const RECALL_MS = 5 * 60_000; // a finished-with screen still comes back for this long
const IN_USE_MS = 2 * 60 * 60_000; // an in-progress screen is dropped after this long untouched
export const DEFAULT_STAY_S = 20;

export const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);

// ── Which screen ────────────────────────────────────────────────────────────

const inProgress = (s) => Boolean(s.ongoing) && !(s.items?.length && s.items.every((i) => i.done));

/** What a look-up should bring back: the agent's screen, or home. */
export function recall({ screen, keep, usedAt, sleptAt, now }) {
  if (!screen) return "home";
  if (keep) return "screen";
  if (inProgress(screen)) return now - usedAt < IN_USE_MS ? "screen" : "home";
  return now - sleptAt < RECALL_MS ? "screen" : "home";
}

// ── Text and lists ──────────────────────────────────────────────────────────

function chunks(body) {
  const lines = hardWrap(body.trim(), LINE);
  const out = [];
  for (let i = 0; i < lines.length; ) {
    while (lines[i] === "") i++; // no page starts blank
    out.push(lines.slice(i, i + PAGE_LINES).join("\n").trimEnd());
    i += PAGE_LINES;
  }
  return out.filter(Boolean).length ? out.filter(Boolean) : [""];
}

const AGENDA_ROWS = 4;

/** Rows of an agenda page. The first page starts at what's next, or shows the end of a finished day. */
export function agendaPage(screen, now) {
  const { events } = screen;
  const next = events.findIndex((e) => e.end > now);
  const last = Math.max(0, events.length - AGENDA_ROWS);
  const first = next < 0 ? last : Math.min(next, last);
  const pages = Math.ceil((events.length - first) / AGENDA_ROWS);
  const page = Math.min(screen.page || 0, pages - 1);
  const from = first + page * AGENDA_ROWS;
  return { next, pages, page, from, rows: events.slice(from, from + AGENDA_ROWS) };
}

/** The step they're on and the one after. */
export function stepOf({ steps, page = 0 }) {
  const at = Math.min(page, steps.length - 1);
  return { at, of: steps.length, now: steps[at], next: steps[at + 1] ?? "" };
}

/** What to lift: "40 × 8", or "8 reps" with no weight. */
export const setLoad = ({ weight, reps }) => (weight ? `${weight} × ${reps}` : /\d$/.test(reps) ? `${reps} reps` : reps);

const GO_MS = 30_000;

/** The corner of a set screen: rest left to the second, then "Go", then which round it is. */
export function restLabel({ restUntil, round, rounds }, now) {
  if (restUntil > now) return `Rest ${countdown(restUntil, now)}`;
  return restUntil && now - restUntil < GO_MS ? "Go" : `Round ${round} of ${rounds}`;
}

function hardWrap(body, width) {
  const out = [];
  for (const para of body.split("\n")) {
    let l = "";
    for (const word of para.split(" ")) {
      if (l && (l + " " + word).length > width) {
        out.push(l);
        l = "";
      }
      l += (l && " ") + word;
      while (l.length > width) {
        out.push(l.slice(0, width));
        l = l.slice(width);
      }
    }
    if (l || !para) out.push(l);
  }
  return out;
}

/** Something waiting for a yes. Every word gets shown, over pages if need be; nothing is cut. */
export function confirmPage({ body, page = 0 }) {
  let lines = hardWrap(body, 34);
  const big = lines.length <= 3;
  if (!big) lines = hardWrap(body, 46);
  const per = big ? 3 : 5;
  const pages = Math.max(1, Math.ceil(lines.length / per));
  const at = Math.min(page, pages - 1);
  return { big, pages, page: at, lines: lines.slice(at * per, (at + 1) * per) };
}

/** 48200 as "48.2k", with a money sign in front or anything else behind. */
export function amount(v, unit = "") {
  const a = Math.abs(v);
  const [n, s] = a >= 999_950_000 ? [v / 1e9, "B"] : a >= 999_950 ? [v / 1e6, "M"] : a >= 10_000 ? [v / 1e3, "k"] : [v, ""];
  const digits = String(+Math.abs(n).toFixed(Math.abs(n) < 1 ? 2 : 1));
  const sign = v < 0 ? "-" : "";
  return /^[$£€₹¥]/.test(unit) ? `${sign}${unit}${digits}${s}` : `${sign}${digits}${s}${unit}`;
}

/** Shares of a whole, biggest first, with the small ones gathered up. */
export function shares(points, max) {
  const sorted = points.filter((p) => p.value > 0).sort((a, b) => b.value - a.value);
  const total = sorted.reduce((n, p) => n + p.value, 0);
  const kept = sorted.length > max ? sorted.slice(0, max - 1) : sorted;
  const rest = total - kept.reduce((n, p) => n + p.value, 0);
  const all = sorted.length > max ? [...kept, { label: "Other", value: rest }] : kept;
  return { total, parts: all.map((p) => ({ ...p, share: p.value / total })) };
}

const REVIEW_ROWS = 6;

/** A review as pages of lines: what needs them first, everything numbered, items never split or cut. */
export function reviewPages({ needs, rest }) {
  const pages = (items, from) => {
    const out = [];
    items.forEach((text, i) => {
      const lines = hardWrap(text, LINE - 4).map((l, k) => (k ? `     ${l}` : `${from + i}.  ${l}`));
      if (!out.length || out.at(-1).length + lines.length > REVIEW_ROWS) out.push([]);
      out.at(-1).push(...lines);
    });
    return out;
  };
  return [...pages(needs, 1).map((lines) => ({ lines })), ...pages(rest, needs.length + 1).map((lines) => ({ lines, rest: true }))];
}

export function pageCount(screen, now = Date.now()) {
  if (screen?.kind === "review") return reviewPages(screen).length;
  if (screen?.kind === "steps") return screen.steps.length;
  if (screen?.kind === "confirm") return confirmPage(screen).pages;
  if (screen?.kind === "agenda") return agendaPage(screen, now).pages;
  if (screen?.kind === "list") return Math.max(1, Math.ceil(screen.items.length / PAGE_ITEMS));
  return screen?.kind === "text" ? chunks(screen.body).length : 1;
}

export function textPage(screen) {
  const pages = pageCount(screen);
  const page = Math.min(screen.page || 0, pages - 1);
  if (screen.kind === "review") {
    const { lines, rest } = reviewPages(screen)[page];
    const about = rest ? "just to know" : `${screen.needs.length} need${screen.needs.length === 1 ? "s" : ""} you`;
    return { title: [clip(screen.title, 30), about, pages > 1 && `${page + 1}/${pages}`].filter(Boolean).join("   "), body: lines.join("\n") };
  }
  const start = page * PAGE_ITEMS;
  const body =
    screen.kind === "list"
      ? screen.items
          .slice(start, start + PAGE_ITEMS)
          .map((it, i) => `${start + i + 1}.  ${it.done === undefined ? "" : it.done ? "√  " : "○ "}${clip(it.text, LINE)}`)
          .join("\n")
      : chunks(screen.body)[page];
  const left = screen.items?.filter((i) => i.done === false).length;
  const count = screen.items?.some((i) => i.done !== undefined) ? `${left} left` : "";
  const more = pages > 1 ? `${page + 1}/${pages}` : "";
  // Empty strings are not valid container content
  return { title: [clip(screen.title, 44), count, more].filter(Boolean).join("   ") || " ", body: body || " " };
}

// ── Chat: the two lines at the bottom ───────────────────────────────────────

const MORE = " ... more";

const PIECE = new RegExp(`\\S{1,${CHAT_LINE - MORE.length}}`, "g"); // words, with endless ones broken up

/** Words into lines no longer than `limits`. @returns the lines, and where the text that didn't fit starts */
function fill(text, limits) {
  const lines = [];
  let end = 0;
  for (const { 0: word, index } of text.matchAll(PIECE)) {
    const joined = lines.length ? lines.at(-1) + (index === end ? "" : " ") + word : word;
    if (lines.length && joined.length <= limits[lines.length - 1] && !text.slice(end, index).includes("\n")) lines[lines.length - 1] = joined;
    else if (lines.length === limits.length) return { lines, rest: index };
    else lines.push(word);
    end = index + word.length;
  }
  return { lines, rest: text.length };
}

/** The start of a reply. If it doesn't fit it ends in "more", and `rest` is what's left to scroll to. */
export function chatStart(text) {
  const all = fill(text, [CHAT_LINE, CHAT_LINE]);
  if (all.rest === text.length) return { words: all.lines.join("\n"), rest: "" };
  const { lines, rest } = fill(text, [CHAT_LINE, CHAT_LINE - MORE.length]);
  return { words: lines.join("\n") + MORE, rest: text.slice(rest).trim() };
}

/** The end of what they're saying, so new words are always in view. */
function chatEnd(text, count) {
  const words = text.trim().split(/\s+/);
  for (let from = 0; ; from++) {
    const lines = hardWrap(`${from ? "..." : '"'}${words.slice(from).join(" ")}"`, CHAT_LINE);
    if (lines.length <= count || from === words.length - 1) return lines.slice(-count).join("\n");
  }
}

/** A reply scrolled down to, in place of whatever was above it. */
export const chatScreen = ({ text, page }) => ({ kind: "text", title: "Atlas", body: text, page });

const DOTS = [".", "..", "..."];

const line = (s) => clip(s.replace(/\s+/g, " "), 52);
const both = (a, b) => [a, b].filter(Boolean).join(": ");

/** What alerts and reviews say on the strip, and which quiet ones that shows. */
export function alertLines({ waiting = [], reviews = [] } = {}) {
  const needs = waiting.filter((a) => a.level === "needs");
  const fyi = waiting.filter((a) => a.level === "fyi");
  const quiet = [
    ...reviews.map((r) => ({ text: `${r.title} ready${r.needs ? `, ${r.needs} need${r.needs === 1 ? "s" : ""} you` : ""}` })),
    ...fyi.map((a) => ({ text: both(a.title, a.detail), id: a.id })),
  ];
  const more = (n) => (n > 0 ? `   +${n}` : "");
  const show = ({ text }, left) => clip(text, 50 - more(left).length) + more(left);
  if (!needs.length) {
    const shown = quiet.slice(0, 2);
    return { needs: false, seen: shown.map((q) => q.id).filter(Boolean), words: shown.map((q, i) => show(q, i === 1 ? quiet.length - 2 : 0)).join("\n") };
  }
  const [first] = needs;
  const lines = quiet.length
    ? [show({ text: both(first.title, first.detail) }, needs.length - 1), show(quiet[0], quiet.length - 1)]
    : [show({ text: first.title }, needs.length - 1), first.detail && line(first.detail)];
  return { needs: true, seen: quiet[0]?.id ? [quiet[0].id] : [], words: lines.filter(Boolean).join("\n") };
}

/**
 * Bottom lines. A circle beside them only ever means the mic is on.
 * @param alerts from alertLines, or null to leave them out
 */
export function strip({ note, heard, doing, thinking, listening, held, offline, alerts, timer }, frame = 0) {
  const said = heard && [chatEnd(heard, doing ? 1 : 2), doing].filter(Boolean).join("\n");
  const reply = note && chatStart(note).words;
  if (listening) return { mark: "●", words: said || reply || (held ? "Listening until you let go" : "Listening") };
  if (thinking) return { mark: DOTS[frame % 3], words: said || doing || "Working on it" };
  if (offline) return { mark: " ", words: "Reconnecting" };
  if (reply) return { mark: " ", words: reply };
  if (alerts?.words) return { mark: alerts.needs ? "!" : " ", words: alerts.words };
  return { mark: " ", words: timer || " " };
}

// ── Timers and takeovers ────────────────────────────────────────────────────

const DONE_TIMER_MS = 2 * 60_000;

/** The next timer to finish, for the corner. Seconds only in the last minute, so the lens isn't redrawn all day. */
export function timerLabel(timers, now) {
  const next = (timers ?? []).filter((t) => t.endsAt > now).sort((a, b) => a.endsAt - b.endsAt)[0];
  if (!next) return "";
  const left = next.endsAt - now;
  return `${clip(next.title, 14)} ${left <= 60_000 ? countdown(next.endsAt, now) : span(left)}`;
}

/** What should cover the lens now: a meeting about to start, then a timer that's done. */
export function takeovers(home, timers, now) {
  const meeting = headsUp(home, now);
  const done = (timers ?? []).filter((t) => t.endsAt <= now && now - t.endsAt < DONE_TIMER_MS);
  return [...(meeting ? [{ ...meeting, kind: "meeting" }] : []), ...done.map((t) => ({ kind: "timer", key: `timer:${t.id}`, title: t.title }))];
}

/** In a meeting, only takeovers light the lens. All-afternoon blocks don't count. */
export const inMeeting = (home, now) => (home?.events ?? []).some((e) => e.start <= now && e.end > now && e.end - e.start < LONG_MS);

// ── Home ────────────────────────────────────────────────────────────────────

export function clock(ms) {
  const d = new Date(ms);
  return `${((d.getHours() + 11) % 12) + 1}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function span(ms) {
  const m = Math.max(0, Math.ceil(ms / 60_000));
  if (m < 60) return m ? `${m} min` : "Now";
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

const hourOf = (ms, day) => (ms - day) / 3_600_000;

/** Blocks for the day line, in hours since midnight, with the start times that fit. */
export function dayLine(events, now, width, date = now) {
  if (!events.length) return null;
  const day = new Date(date).setHours(0, 0, 0, 0);
  const at = events.map((e) => ({ from: Math.max(0, hourOf(e.start, day)), to: Math.min(24, hourOf(e.end, day)), e }));
  const from = Math.min(9, ...at.map((a) => Math.floor(a.from)));
  const to = Math.max(18, ...at.map((a) => Math.ceil(a.to)));
  const x = (h) => ((h - from) / (to - from)) * width;
  const next = events.find((e) => e.end > now);
  let free = -Infinity;
  const blocks = at.map(({ from: a, to: b, e }) => {
    const past = e.end <= now;
    const label = clock(e.start);
    const fits = !past && x(a) > free && x(a) + label.length * 8.2 <= width + 8;
    if (fits) free = x(a) + label.length * 8.2 + 8;
    return { x: x(a), w: Math.max(4, x(b) - x(a) - 3), tone: past ? 0 : e === next ? 2 : 1, label: fits ? label : "" };
  });
  const h = hourOf(now, day);
  return { blocks, now: h >= from && h <= to ? x(h) : null };
}

export const HEADS_UP_MS = 2 * 60_000;
const BUSY_TASKS_MS = 10 * 60_000; // closer than this to a meeting, it's too late to start something
const LONG_MS = 3 * 60 * 60_000; // tasks still show during all-afternoon blocks
const FUSE = { width: 180, ms: 60 * 60_000 };
const AHEAD_PER_HOUR = 60;

const midnight = (ms, days = 0) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
};

function dayName(ms, now) {
  if (ms < midnight(now, 2)) return "Tomorrow";
  return new Date(ms).toLocaleDateString("en-US", { weekday: "long" });
}

/**
 * The home bar. Left of `FUSE.width` a fuse burns down to what's next; right of
 * it are the meetings after that, spaced by time.
 */
function homeBar({ from, events, left = null, caption = "", bright = false }, width) {
  let free = -Infinity;
  const blocks = [];
  for (const [i, e] of events.entries()) {
    const x = FUSE.width + ((Math.max(e.start, from) - from) / 3_600_000) * AHEAD_PER_HOUR;
    const w = Math.min(width - x, ((e.end - Math.max(e.start, from)) / 3_600_000) * AHEAD_PER_HOUR - 3);
    if (w <= 0 || x > width - 10) continue;
    const label = clock(e.start);
    const fits = x > free && x + label.length * 8.6 <= width + 8;
    if (fits) free = x + label.length * 8.6 + 8;
    blocks.push({ x, w: Math.max(4, w), tone: bright && i === 0 ? 2 : 1, label: fits ? label : "" });
  }
  return { fuse: left === null ? null : FUSE.width * (1 - left), fuseEnd: FUSE.width - 4, blocks, caption };
}

/** Everything on the home screen, from the Mac's data and the time. */
export function homeView(home, now, width = 544) {
  const events = home?.events ?? [];
  const today = events.filter((e) => e.end > now && e.start < midnight(now, 1));
  const current = today.filter((e) => e.start <= now).at(-1);
  const ahead = today.filter((e) => e.start > now);
  const next = ahead[0];
  const time = clock(now);
  const all = home?.day === dateKey(now) ? home.tasks : [];
  const tasks = { shown: all.length > 3 ? all.slice(0, 2) : all, more: all.length > 3 ? all.length - 2 : 0 };
  const none = { shown: [], more: 0 };

  if (current) {
    const long = current.end - current.start >= LONG_MS;
    const left = (current.end - now) / (current.end - current.start);
    return {
      hero: span(current.end - now), label: `left in ${current.title}`, urgent: false, time,
      tasks: long ? tasks : none, bar: homeBar({ from: current.end, events: ahead, left }, width),
    };
  }
  if (next) {
    const gap = next.start - now;
    const urgent = gap <= BUSY_TASKS_MS;
    const left = Math.min(1, gap / FUSE.ms);
    return {
      hero: span(gap), label: next.title, urgent, time,
      tasks: urgent ? none : tasks, bar: homeBar({ from: next.start, events: ahead, left, bright: true }, width),
    };
  }
  const later = events.find((e) => e.start >= midnight(now, 1));
  if (later) {
    const that = events.filter((e) => e.start >= later.start && e.start < midnight(later.start, 1));
    const caption = dayName(later.start, now);
    return {
      hero: time, label: `${later.title} at ${clock(later.start)}`, urgent: false, time: "", tasks,
      bar: homeBar({ from: later.start, events: that, caption }, width),
    };
  }
  const label = !home ? "" : home.error ? "Calendar unavailable" : "Nothing coming up";
  return { hero: time, label, urgent: false, time: "", tasks, bar: null };
}

export function dateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Meetings starting within two minutes, together if they start at once. */
export function headsUp(home, now) {
  const soon = (home?.events ?? []).filter((e) => e.start > now && e.start - now <= HEADS_UP_MS);
  if (!soon.length) return null;
  const { start } = soon[0];
  const titles = soon.filter((e) => e.start === start).map((e) => e.title);
  return { start, title: titles.join(" + "), key: `${start}|${titles.join("|")}` };
}

export function countdown(endsAt, now) {
  const s = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${mm.padStart(2, "0")}` : mm}:${String(s % 60).padStart(2, "0")}`;
}
