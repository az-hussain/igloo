/**
 * Reads their calendars. Main calendars come from Google's private read-only
 * links (.claude/calendars.json), which have every event; Superhuman's list
 * leaves out the ones Google makes from emails, like flights. Superhuman covers
 * the other calendars, and any link that's missing or broken.
 *
 * A link is a password to that calendar: it never goes in logs or errors.
 */

import ICAL from "ical.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { withSuperhuman } from "../mcp/superhuman.js";

const LINK = /^https:\/\/calendar\.google\.com\/calendar\/ical\/([^/]+)\/private-[^/]+\/basic\.ics$/;
const MAX_REPEATS = 20_000; // a daily event for fifty years
const FRESH_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** @returns { email, url }, or null if it isn't one of Google's private calendar links */
export function readLink(text) {
  const url = String(text).trim();
  const email = LINK.exec(url)?.[1];
  return email ? { email: decodeURIComponent(email), url } : null;
}

export function loadLinks(home) {
  try {
    return JSON.parse(readFileSync(resolve(home, ".claude/calendars.json"), "utf8"));
  } catch {
    return [];
  }
}

const pad = (n) => String(n).padStart(2, "0");
const dayOf = (t) => `${t.year}-${pad(t.month)}-${pad(t.day)}`;
const mailbox = (v) => String(v ?? "").replace(/^mailto:/i, "").toLowerCase();

/** Leave out one-off events that can't be in range before parsing; years of history are slow to read. */
function trim(ics, from, to) {
  const [lo, hi] = [from - 60 * DAY_MS, to + 2 * DAY_MS].map((ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, ""));
  return ics.replace(/BEGIN:VEVENT\r?\n[\s\S]*?END:VEVENT\r?\n?/g, (event) => {
    if (/^(RRULE|RDATE|RECURRENCE-ID)/m.test(event)) return event;
    const day = /^DTSTART[^:]*:(\d{8})/m.exec(event)?.[1];
    return day && (day < lo || day > hi) ? "" : event;
  });
}

/** Events between two times (ms), repeats written out, in the same shape as Superhuman's. */
export function parseCalendar(ics, from, to, email = "") {
  const root = new ICAL.Component(ICAL.parse(trim(ics, from, to)));
  for (const zone of root.getAllSubcomponents("vtimezone")) ICAL.TimezoneService.register(zone);
  // Without a list of its own, ical.js gives every series every other series' moved dates
  const all = root.getAllSubcomponents("vevent").map((c) => new ICAL.Event(c, { exceptions: [] }));
  const series = new Map(all.filter((e) => !e.isRecurrenceException()).map((e) => [e.uid, e]));
  const alone = [];
  for (const e of all.filter((x) => x.isRecurrenceException())) series.get(e.uid)?.isRecurring() ? series.get(e.uid).relateException(e) : alone.push(e);

  const out = [];
  const add = (e, start, end, repeats) => {
    // An all-day date belongs to the day wherever they are
    const at = (t) => (t.isDate ? new Date(t.year, t.month - 1, t.day).getTime() : t.toJSDate().getTime());
    if (at(end) <= from && at(end) !== at(start)) return;
    if (at(start) >= to || at(start) < from - 60 * DAY_MS) return;
    if (e.component.getFirstPropertyValue("status") === "CANCELLED") return;
    const me = e.attendees.find((a) => mailbox(a.getFirstValue()) === mailbox(email));
    const id = /^(.+)@google\.com$/.exec(e.uid)?.[1];
    out.push({
      title: e.summary || "Busy",
      start: start.isDate ? dayOf(start) : new Date(at(start)).toISOString(),
      end: end.isDate ? dayOf(end) : new Date(at(end)).toISOString(),
      is_all_day: start.isDate,
      ...(e.location ? { location: e.location } : {}),
      ...(me ? { my_status: String(me.getParameter("partstat") || "").toLowerCase().replace("-", "_") } : {}),
      ...(id && !repeats ? { event_id: id } : {}),
      is_recurring: repeats,
    });
  };

  for (const e of [...series.values(), ...alone]) {
    if (!e.startDate) continue;
    if (!e.isRecurring() || alone.includes(e)) {
      add(e, e.startDate, e.endDate, alone.includes(e));
      continue;
    }
    const moved = Object.values(e.exceptions); // may land in range from a date outside it
    const each = e.iterator();
    for (let n = 0, next; n < MAX_REPEATS && (next = each.next()); n++) {
      if (next.toJSDate().getTime() > to + DAY_MS) break;
      if (next.toJSDate().getTime() < from - 60 * DAY_MS) continue;
      const { item, startDate, endDate } = e.getOccurrenceDetails(next);
      if (!moved.includes(item)) add(item, startDate, endDate, true);
    }
    for (const m of moved) add(m, m.startDate, m.endDate, true);
  }
  return out;
}

const cache = new Map();
export async function fetchLink(url) {
  const had = cache.get(url);
  if (had && Date.now() - had.at < FRESH_MS) return had.ics;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  if (!res?.ok) throw new Error(res ? `Google answered ${res.status}` : "couldn't reach Google");
  const ics = await res.text();
  if (!ics.startsWith("BEGIN:VCALENDAR")) throw new Error("that link isn't a calendar");
  cache.set(url, { at: Date.now(), ics });
  return ics;
}

/** @returns { events, problems }: every event between two times (ms), each with its calendar's name */
export async function readCalendars(home, from, to, { superhuman = withSuperhuman, links = loadLinks(home), get = fetchLink } = {}) {
  const problems = [];
  const lists = await Promise.all(links.map(async ({ email, url }) => {
    try {
      return { email, events: parseCalendar(await get(url), from, to, email).map((e) => ({ ...e, calendar: email })) };
    } catch (e) {
      problems.push(`The private link for ${email} failed (${e.message}).`);
      return null;
    }
  }));
  const linked = lists.filter(Boolean);
  const range = { start_date: new Date(from).toISOString(), end_date: new Date(to - 1000).toISOString(), max_results: 250 };
  let rest = [];
  try {
    rest = await superhuman(home, async (call) => {
      const { accounts } = await call("list_accounts");
      const found = await Promise.all(accounts.map(async ({ accountEmail: acting_email }) => {
        const { calendars } = await call("list_calendars", { acting_email });
        const wanted = calendars.filter((c) => !c.calendar_id.includes("#holiday@") && !(c.primary && linked.some((l) => mailbox(l.email) === mailbox(acting_email))));
        return Promise.all(wanted.map(async (c) => {
          if (c.primary) problems.push(`${acting_email} came from Superhuman, which leaves out events made from emails (flights, bookings).`);
          const { events } = await call("list_calendar_events", { acting_email, calendar_id: c.calendar_id, ...range });
          return events.map((e) => ({ ...e, calendar: c.primary ? acting_email : c.name }));
        }));
      }));
      return found.flat(2);
    });
  } catch (e) {
    if (!linked.length) throw e;
    problems.push(`Superhuman failed (${e.message}), so only the main calendars are here.`);
  }
  const events = [...linked.flatMap((l) => l.events), ...rest];
  return { events: events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)), problems };
}

const clockOf = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** For the agent to read. */
export function calendarText({ events, problems }) {
  const days = new Map();
  for (const e of events) {
    const day = e.is_all_day ? new Date(`${e.start}T00:00`) : new Date(e.start);
    const name = day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    const more = [e.location, e.my_status && e.my_status !== "accepted" && `your reply: ${e.my_status}`, e.calendar, e.event_id && `id ${e.event_id}`];
    const when = e.is_all_day ? "All day" : `${clockOf(e.start)} to ${clockOf(e.end)}`;
    days.set(name, [...(days.get(name) ?? []), `- ${when}: ${e.title} (${more.filter(Boolean).join("; ")})`]);
  }
  const list = [...days].map(([day, rows]) => `${day}\n${rows.join("\n")}`).join("\n\n");
  return [list || "Nothing on any calendar.", problems.length && `Note: ${problems.join(" ")}`].filter(Boolean).join("\n\n");
}
