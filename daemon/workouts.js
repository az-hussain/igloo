/** The workout log: one row per set in a CSV the agent reads and writes through `igloo workouts`. */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const COLUMNS = ["date", "workout", "exercise", "set", "weight", "reps", "seconds", "warmup", "note"];
const NUMBERS = ["set", "weight", "reps", "seconds"];

const quote = (v) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function cells(line) {
  const out = [];
  for (const m of line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) out.push(m[1]?.replaceAll('""', '"') ?? m[2]);
  return out;
}

export function parseLog(csv) {
  const [head, ...lines] = csv.split("\n").filter(Boolean);
  if (head !== COLUMNS.join(",")) throw new Error("the workout log's first line isn't what it should be; not touching it");
  return lines.map((l, i) => {
    const values = cells(l);
    if (values.length !== COLUMNS.length) throw new Error(`line ${i + 2} of the workout log is damaged; not touching it`);
    const row = Object.fromEntries(COLUMNS.map((c, k) => [c, values[k]]));
    for (const c of NUMBERS) row[c] = row[c] === "" ? null : Number(row[c]);
    return { ...row, warmup: row.warmup === "yes" };
  });
}

const formatLog = (rows) =>
  [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => (c === "warmup" ? (r.warmup ? "yes" : "") : quote(String(r[c] ?? "")))).join(","))].join("\n") + "\n";

export const readLog = (file) => (existsSync(file) ? parseLog(readFileSync(file, "utf8")) : []);

export function writeLog(file, rows) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.${process.pid}.tmp`, formatLog(rows));
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** Every exercise in the log, most sets first. */
export function exercises(rows, words = "") {
  const counts = new Map();
  for (const r of rows) counts.set(r.exercise, (counts.get(r.exercise) ?? 0) + 1);
  const wanted = words.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return [...counts].filter(([name]) => wanted.every((w) => name.toLowerCase().includes(w))).sort((a, b) => b[1] - a[1]);
}

/** The name as logged before. A new one has to be meant, or a slip would start a second history. */
function known(rows, name, isNew) {
  const found = rows.find((r) => same(r.exercise, name));
  if (found || isNew) return found?.exercise ?? name;
  const near = [...new Set(name.split(/[^A-Za-z0-9]+/).filter((w) => w.length > 2).flatMap((w) => exercises(rows, w).map(([n]) => n)))].slice(0, 6);
  throw new Error(`"${name}" isn't in the log. ${near.length ? `Did you mean: ${near.join("; ")}? ` : ""}If it's really a new exercise, add "new": true`);
}

function count(v, what, { max, whole = true }) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !(v >= 0 && v <= max) || (whole && !Number.isInteger(v))) throw new Error(`${what} must be a ${whole ? "whole " : ""}number from 0 to ${max}`);
  return v;
}

/** Add sets. The same date, exercise and set number replaces the old one, so a correction is just logging it again. */
export function addSets(rows, { workout, date, sets, new: isNew = false }, today) {
  const day = date ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new Error("date must be YYYY-MM-DD");
  if (day > today) throw new Error(`${day} hasn't happened yet`);
  if (!clean(workout, 40)) throw new Error("workout is required, e.g. Upper");
  if (!Array.isArray(sets) || !sets.length) throw new Error("sets must be a non-empty array");
  const saved = sets.map((s, i) => {
    const name = clean(s?.exercise, 80);
    if (!name) throw new Error(`set ${i + 1} needs an exercise`);
    const row = {
      date: day, workout: clean(workout, 40), exercise: known(rows, name, isNew),
      set: count(s.set, "set", { max: 50 }), weight: count(s.weight, "weight", { max: 2000, whole: false }),
      reps: count(s.reps, "reps", { max: 1000 }), seconds: count(s.seconds, "seconds", { max: 36_000 }),
      warmup: s.warmup === true, note: clean(s.note, 200),
    };
    if (!row.set) throw new Error(`${name} needs its set number, from 1`);
    if (row.reps === null && row.seconds === null) throw new Error(`${name} set ${row.set} needs reps or seconds`);
    return row;
  });
  const id = (r) => `${r.date}|${r.exercise}|${r.warmup}|${r.set}`;
  const all = new Map(rows.map((r) => [id(r), r]));
  const replaced = saved.filter((r) => all.has(id(r))).length;
  for (const r of saved) all.set(id(r), r);
  return { rows: [...all.values()].sort((a, b) => a.date.localeCompare(b.date)), saved, replaced };
}

export function removeSet(rows, date, exercise, set) {
  const left = rows.filter((r) => !(r.date === date && same(r.exercise, exercise) && r.set === set && !r.warmup));
  if (left.length === rows.length) throw new Error(`nothing logged for ${exercise} set ${set} on ${date}`);
  return left;
}

const amount = (r) => (r.reps === null ? `${r.seconds}s` : String(r.reps));

/** "40 lb x 8, 8, 7"; a new weight starts a new group. */
export function describeSets(sets) {
  const groups = [];
  for (const r of sets) {
    const label = `${r.weight ? `${r.weight} lb` : "bodyweight"}${r.warmup ? " warm-up" : ""}`;
    if (groups.at(-1)?.label === label) groups.at(-1).amounts.push(amount(r));
    else groups.push({ label, amounts: [amount(r)] });
  }
  return groups.map((g) => `${g.label} x ${g.amounts.join(", ")}`).join("; ");
}

const byDate = (rows) => [...Map.groupBy(rows, (r) => r.date)];

const ofExercise = (rows, name) => rows.filter((r) => r.exercise === known(rows, name));

export const lastTimes = (rows, name, n = 3) => byDate(ofExercise(rows, name)).slice(-n).reverse()
  .map(([date, sets]) => `${date}: ${describeSets(sets)}${sets.some((s) => s.note) ? ` (${[...new Set(sets.map((s) => s.note).filter(Boolean))].join("; ")})` : ""}`);

/** What the best set suggests they could lift once (Epley). Only for comparing a lift with itself. */
const oneRep = (r) => (r.weight ? r.weight * (1 + r.reps / 30) : 0);

/** One line per session: the best set, and the total. */
export function trend(rows, name, n = 12) {
  return byDate(ofExercise(rows, name).filter((r) => !r.warmup)).slice(-n).map(([date, sets]) => {
    const best = sets.reduce((a, b) => ((oneRep(b) || amountOf(b)) > (oneRep(a) || amountOf(a)) ? b : a));
    const parts = [`best ${describeSets([best])}`];
    if (oneRep(best)) parts.push(`est. one-rep max ${Math.round(oneRep(best))} lb`, `total ${Math.round(sets.reduce((t, r) => t + (r.weight ?? 0) * (r.reps ?? 0), 0))} lb`);
    else parts.push(`total ${sets.reduce((t, r) => t + amountOf(r), 0)} ${best.reps === null ? "seconds" : "reps"}`);
    return `${date}: ${parts.join(", ")}`;
  });
}

const amountOf = (r) => r.reps ?? r.seconds ?? 0;

/** Whole workouts, latest first. */
export function recent(rows, n = 3, date = null) {
  const days = byDate(rows).filter(([d]) => !date || d === date);
  return days.slice(-n).reverse().map(([d, sets]) =>
    [`${d} ${[...new Set(sets.map((s) => s.workout))].join(", ")} (${plural(sets.length, "set")})`,
      ...[...Map.groupBy(sets, (s) => s.exercise)].map(([name, own]) => `  ${name}: ${describeSets(own)}`)].join("\n"));
}
