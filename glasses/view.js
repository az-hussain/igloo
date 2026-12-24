/** Pure view logic: data in, what to show out. No SDK, canvas or timers, so it runs in tests and on the Mac. */

export const PAGE_ITEMS = 6;
const PAGE_CHARS = 230;
const LINE = 46;
const STRIP = 110; // two lines beside the mark
const RECALL_MS = 5 * 60_000; // a finished-with screen still comes back for this long
const IN_USE_MS = 2 * 60 * 60_000; // an in-progress screen is dropped after this long untouched
export const DEFAULT_STAY_S = 20;

export const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);

// ── Which screen ────────────────────────────────────────────────────────────

const inProgress = (s, now) =>
  s.kind === "timer" ? now < s.endsAt : Boolean(s.ongoing) && !(s.items?.length && s.items.every((i) => i.done));

/** What a look-up should bring back: the agent's screen, or home. */
export function recall({ screen, keep, usedAt, sleptAt, now }) {
  if (!screen) return "home";
  if (keep) return "screen";
  if (screen.kind === "timer" && now < screen.endsAt) return "screen";
  if (inProgress(screen, now)) return now - usedAt < IN_USE_MS ? "screen" : "home";
  return now - Math.max(sleptAt, screen.endsAt ?? 0) < RECALL_MS ? "screen" : "home";
}

// ── Text and lists ──────────────────────────────────────────────────────────

function chunks(body) {
  const out = [""];
  for (const word of body.split(/(?<=\s)/)) {
    if ((out.at(-1) + word).length > PAGE_CHARS && out.at(-1)) out.push("");
    out[out.length - 1] += word;
  }
  return out.map((c) => c.trim());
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

export function pageCount(screen, now = Date.now()) {
  if (screen?.kind === "steps") return screen.steps.length;
  if (screen?.kind === "confirm") return confirmPage(screen).pages;
  if (screen?.kind === "agenda") return agendaPage(screen, now).pages;
  if (screen?.kind === "list") return Math.max(1, Math.ceil(screen.items.length / PAGE_ITEMS));
  return screen?.kind === "text" ? chunks(screen.body).length : 1;
}

export function textPage(screen) {
  const pages = pageCount(screen);
  const page = Math.min(screen.page || 0, pages - 1);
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

// ── The conversation strip ──────────────────────────────────────────────────

const SPIN = ["◐", "●", "◑", "○"]; // the lens font has no ✓, ◓ or ◒, and drops missing symbols silently

/** Bottom line: a mark, present only when there's something to say, and up to two lines of words. */
export function strip({ note, heard, doing, nudge, thinking, listening, offline }, frame = 0) {
  if (listening) return { mark: "●", words: note ? clip(note, STRIP) : "Listening" };
  if (thinking) return { mark: SPIN[frame % 4], words: [heard && clip(`"${heard}"`, 50), doing].filter(Boolean).join("\n") || "Working on it" };
  if (offline) return { mark: "○", words: "Reconnecting" };
  const words = note || nudge?.text;
  return words ? { mark: "◎", words: clip(words, STRIP) } : { mark: " ", words: " " };
}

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
