/**
 * What's waiting for them on the glasses: alerts, reviews and timers. Lives in
 * one small JSON file so a restart loses nothing; the lens only draws it.
 *
 * Levels: "needs" stays until it's handled or cleared, "fyi" goes once seen.
 * Meetings and finished timers take over the lens; the app does that itself.
 */

import { readFileSync, writeFileSync, renameSync } from "node:fs";
import crypto from "node:crypto";
import { clock } from "../glasses/view.js";

const DAY_MS = 24 * 60 * 60_000;
const CONFIRM_MS = 10_000; // how long the app has to get a finished timer onto the lens
const DONE_TIMER_MS = 2 * 60_000; // a finished timer still takes over for this long
const MAX_ALERTS = 50;
const MAX_TIMERS = 5;

const line = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** @param remind (text) => void  tell them some other way, if the app didn't show a finished timer */
export function createAlerts({ file, onChange = () => {}, remind = () => {}, log = () => {} }) {
  let data = { alerts: [], reviews: [], timers: [] };
  const clocks = new Map();
  const confirmed = new Set();
  try {
    if (file) data = { ...data, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch (e) {
    if (e.code !== "ENOENT") log(`GLASSES ALERTS ERROR: ${e.message}`);
  }

  function prune() {
    const old = Date.now() - DAY_MS;
    data.alerts = data.alerts.filter((a) => (a.clearedAt ? a.clearedAt > old : a.level === "needs" || a.at > old)).slice(-MAX_ALERTS);
    data.reviews = data.reviews.filter((r) => r.at > old);
    data.timers = data.timers.filter((t) => t.endsAt > Date.now() - DONE_TIMER_MS);
  }

  function save() {
    prune();
    try {
      if (file) {
        writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      }
    } catch (e) {
      log(`GLASSES ALERTS ERROR: ${e.message}`);
    }
    onChange();
  }

  const isOpen = (a) => !a.clearedAt;
  const waiting = () => {
    const open = data.alerts.filter(isOpen).reverse(); // newest first
    return [...open.filter((a) => a.level === "needs"), ...open.filter((a) => a.level === "fyi")];
  };

  /** The same key replaces what it said before, so one agent never fills the list. */
  function add({ key = crypto.randomUUID(), level, title, detail }) {
    if (!["needs", "fyi"].includes(level)) throw new Error("level must be needs or fyi");
    const alert = { id: crypto.randomUUID(), key: line(key, 120), level, title: line(title, 60), detail: line(detail, 120), at: Date.now() };
    if (!alert.title) throw new Error("title is required");
    data.alerts = data.alerts.filter((a) => a.key !== alert.key || a.clearedAt);
    data.alerts.push(alert);
    save();
    return alert;
  }

  function clear(match) {
    const hit = data.alerts.filter((a) => isOpen(a) && match(a));
    for (const a of hit) a.clearedAt = Date.now();
    if (hit.length) save();
    return hit.length;
  }

  function watch(timer) {
    const left = timer.endsAt - Date.now();
    clocks.set(timer.id, setTimeout(() => {
      add({ key: `timer:${timer.id}`, level: "fyi", title: `${timer.title} timer done at ${clock(timer.endsAt)}` });
      clocks.set(timer.id, setTimeout(() => {
        clocks.delete(timer.id);
        if (!confirmed.delete(`timer:${timer.id}`)) remind(`${timer.title} timer is done.`);
      }, CONFIRM_MS).unref());
    }, Math.max(0, left)).unref());
  }

  function stopTimers(match = () => true) {
    const hit = data.timers.filter((t) => t.endsAt > Date.now() && match(t));
    for (const t of hit) {
      clearTimeout(clocks.get(t.id));
      clocks.delete(t.id);
    }
    data.timers = data.timers.filter((t) => !hit.includes(t));
    if (hit.length) save();
    return hit.length;
  }

  // One that ended while we were down still gets announced, unless it's long past
  prune();
  data.timers.filter((t) => !data.alerts.some((a) => a.key === `timer:${t.id}`)).forEach(watch);

  return {
    add,
    clear,
    waiting,
    /** Everything from the last day, what's still waiting first, in the order `waiting` numbers it. */
    recent: () => [...waiting(), ...data.alerts.filter((a) => a.clearedAt).reverse()],
    seen: (ids) => clear((a) => a.level === "fyi" && ids.includes(a.id)),
    startTimer(title, minutes) {
      if (!(minutes > 0 && minutes <= 24 * 60)) throw new Error("minutes must be between 0 and 1440");
      const name = line(title, 24) || "Timer";
      stopTimers((t) => t.title === name); // setting it again replaces it
      if (data.timers.length >= MAX_TIMERS) throw new Error(`at most ${MAX_TIMERS} timers`);
      const timer = { id: crypto.randomUUID(), title: name, endsAt: Date.now() + minutes * 60_000 };
      data.timers.push(timer);
      watch(timer);
      save();
    },
    stopTimers,
    /** The app put a finished timer on the lens. */
    confirm: (key) => confirmed.add(key),
    /** They tapped a finished timer away. */
    dismiss(key) {
      data.timers = data.timers.filter((t) => `timer:${t.id}` !== key);
      if (!clear((a) => a.key === key)) save();
    },
    addReview({ title, needs, rest }) {
      const review = { title, needs, rest, at: Date.now() };
      data.reviews = [...data.reviews.filter((r) => r.title !== title), review];
      save();
    },
    /** Newest review, or the newest whose title mentions a word. */
    review: (word = "") => data.reviews.filter((r) => r.title.toLowerCase().includes(word)).at(-1),
    reviews: () => data.reviews,
    endReview(title) {
      const left = data.reviews.filter((r) => r.title.toLowerCase() !== String(title).toLowerCase());
      const gone = left.length < data.reviews.length;
      data.reviews = left;
      if (gone) save();
      return gone;
    },
    /** What the app needs to draw. */
    forLens() {
      prune();
      return {
        waiting: waiting().map(({ id, level, title, detail }) => ({ id, level, title, detail })),
        reviews: data.reviews.map((r) => ({ title: r.title, needs: r.needs.length })),
        timers: data.timers,
      };
    },
  };
}
