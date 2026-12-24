/** Live data for the glasses' home screen: meetings for the next few days and today's open tasks. */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { withSuperhuman } from "../mcp/superhuman.js";
import { dateKey, headsUp, HEADS_UP_MS } from "../glasses/view.js";

const REFRESH_MS = 90_000;
const IDLE_REFRESH_MS = 5 * 60_000; // app closed: often enough to warn before meetings
const CONFIRM_MS = 10_000; // how long the app has to get a warning onto the lens
const DAYS_AHEAD = 4; // Friday evening can still show Monday

/**
 * Open tasks under the day's own date heading, in file order; other days never
 * count. Forgiving about form: "- [ ] x", "- x", "1. x" and a bare "x" are all
 * tasks, "- [x] x" is done, and indented lines are notes on the task above.
 */
export function readTasks(markdown, day) {
  const tasks = [];
  let inDay = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(raw)) {
      inDay = raw.includes(day);
      continue;
    }
    if (!inDay || !raw.trim() || /^\s/.test(raw) || /^([-*_]\s*){3,}$/.test(raw)) continue;
    const item = raw.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
    if (/^\[[^ \]]\]/.test(item)) continue;
    const text = item
      .replace(/^\[ ?\]\s*/, "")
      .replace(/\s+[—-]+\s*prep:.*$/i, "")
      .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`~]{2,}|`/g, "")
      .trim();
    if (text) tasks.push(text.slice(0, 120));
  }
  return tasks;
}

/** Timed events only, oldest first, with copies of one meeting on two calendars merged. */
export function tidyEvents(raw) {
  const seen = new Set();
  return raw
    .filter((e) => !e.is_all_day && e.my_status !== "declined")
    .map((e) => ({ title: String(e.title || "Busy").replace(/\s+/g, " ").trim().slice(0, 80), start: Date.parse(e.start), end: Date.parse(e.end) }))
    .filter((e) => e.end > e.start)
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .filter((e) => {
      const key = `${e.title}|${e.start}`;
      return !seen.has(key) && seen.add(key);
    });
}

async function fetchEvents(igloo, now) {
  const at = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const range = { start_date: at(0).toISOString(), end_date: new Date(at(DAYS_AHEAD) - 1000).toISOString(), max_results: 100 };
  return withSuperhuman(igloo, async (call) => {
    const { accounts } = await call("list_accounts");
    const lists = await Promise.all(accounts.map(async ({ accountEmail: acting_email }) => {
      const { calendars } = await call("list_calendars", { acting_email });
      const wanted = calendars.filter((c) => !c.calendar_id.includes("#holiday@"));
      const found = await Promise.all(wanted.map((c) => call("list_calendar_events", { acting_email, calendar_id: c.calendar_id, ...range })));
      return found.flatMap((f) => f.events);
    }));
    return tidyEvents(lists.flat());
  });
}

/**
 * @param connected () => boolean        the glasses app is open right now
 * @param remind    (event) => void      warn some other way, if the app didn't confirm it did
 */
export function createHome({ igloo, tasksDir, connected, onChange, remind, log, events = fetchEvents }) {
  let data = null;
  let running = null;
  let fetchedAt = 0;
  let problem = "";

  async function load() {
    const now = new Date();
    const day = dateKey(now);
    let tasks = [];
    try {
      if (tasksDir) tasks = readTasks(readFileSync(resolve(tasksDir.replace(/^~/, homedir()), `${day.slice(0, 7)}.md`), "utf8"), day);
    } catch (e) {
      if (e.code !== "ENOENT") log(`GLASSES TASKS ERROR: ${e.message}`);
    }
    let next;
    try {
      next = { day, tasks, events: await events(igloo, now) };
      problem = "";
    } catch (e) {
      if (problem !== e.message) log(`GLASSES CALENDAR ERROR: ${e.message}`);
      problem = e.message;
      next = { day, tasks, events: data?.events.filter((e) => e.end > now) ?? [], error: !data || Boolean(data.error) };
    }
    fetchedAt = Date.now();
    const changed = JSON.stringify(next) !== JSON.stringify(data);
    data = next;
    if (changed) onChange();
  }

  const refresh = () => (running ??= load().finally(() => (running = null)));
  const stale = () => Date.now() - fetchedAt > REFRESH_MS;
  const warned = new Set();
  const timer = setInterval(() => {
    if (Date.now() - fetchedAt > (connected() ? REFRESH_MS : IDLE_REFRESH_MS)) refresh();
    const soon = headsUp(data, Date.now());
    // An open connection proves nothing (a locked phone keeps one), so only a confirmation counts
    if (!soon || warned.has(soon.key) || soon.start - Date.now() > HEADS_UP_MS - CONFIRM_MS) return;
    warned.add(soon.key);
    remind(soon);
  }, 5000);
  timer.unref();
  return { get: () => data, refresh, warned: (key) => warned.add(key), refreshIfStale: () => (stale() ? refresh() : undefined), stop: () => clearInterval(timer) };
}
