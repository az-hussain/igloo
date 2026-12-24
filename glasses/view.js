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

export function pageCount(screen, now = Date.now()) {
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

export function homeView(home, now) {
  const events = home?.events ?? [];
  const current = events.filter((e) => e.start <= now && now < e.end).at(-1);
  const next = events.find((e) => e.start > now);
  const time = clock(now);
  const base = { tasks: home?.tasks || 0, line: dayLine(events, now, 544), time };
  if (current) return { ...base, hero: span(current.end - now), label: `left in ${current.title}` };
  if (next) return { ...base, hero: span(next.start - now), label: next.title };
  const label = home?.error ? "Calendar unavailable" : !home ? "" : events.length ? "Nothing else today" : "Nothing on today";
  return { ...base, time: "", hero: time, label };
}

export function countdown(endsAt, now) {
  const s = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${mm.padStart(2, "0")}` : mm}:${String(s % 60).padStart(2, "0")}`;
}
