/** Live data for the glasses' home screen: today's meetings and how many tasks are left. */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { withSuperhuman } from "../mcp/superhuman.js";

const REFRESH_MS = 90_000;
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Open top-level checkboxes under today's "### YYYY-MM-DD" heading; 0 if there's no entry yet. */
export function countTasks(markdown, day) {
  const lines = markdown.split("\n");
  const at = lines.findIndex((l) => l.trim() === `### ${day}`);
  if (at < 0) return 0;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^#{1,3} /.test(l));
  return rest.slice(0, end < 0 ? undefined : end).filter((l) => /^- \[ \] \S/.test(l)).length;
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
  const from = new Date(now).setHours(0, 0, 0, 0);
  const range = { start_date: new Date(from).toISOString(), end_date: new Date(new Date(from).setDate(new Date(from).getDate() + 1) - 1000).toISOString() };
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

/** Keeps itself fresh only while `active()` says the app is open. */
export function createHome({ igloo, tasksDir, active, onChange, log, events = fetchEvents }) {
  let data = null;
  let running = null;
  let fetchedAt = 0;
  let problem = "";

  async function load() {
    const now = new Date();
    const day = ymd(now);
    let tasks = 0;
    try {
      if (tasksDir) tasks = countTasks(readFileSync(resolve(tasksDir.replace(/^~/, homedir()), `${day.slice(0, 7)}.md`), "utf8"), day);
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
      // Yesterday's meetings are worse than none
      next = { day, tasks, events: data?.day === day ? data.events : [], error: data?.day !== day || Boolean(data.error) };
    }
    fetchedAt = Date.now();
    const changed = JSON.stringify(next) !== JSON.stringify(data);
    data = next;
    if (changed) onChange();
  }

  const refresh = () => (running ??= load().finally(() => (running = null)));
  const stale = () => Date.now() - fetchedAt > REFRESH_MS;
  const timer = setInterval(() => active() && stale() && refresh(), 5000);
  timer.unref();
  return { get: () => data, refresh, refreshIfStale: () => (stale() ? refresh() : undefined), stop: () => clearInterval(timer) };
}
