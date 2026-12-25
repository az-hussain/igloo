#!/usr/bin/env node

/** igloo workouts: save sets to the workout log and look things up in it. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { addSets, describeSets, exercises, lastTimes, readLog, recent, removeSet, trend, writeLog } from "../daemon/workouts.js";

const USAGE = `igloo workouts <command>     (weights are in lb, per dumbbell)

  log '<json>'                    {"workout":"Upper","sets":[{"exercise":"Pull Up","set":1,"reps":8},
                                   {"exercise":"Incline Bench Press (Dumbbell)","set":1,"weight":40,"reps":8}]}
                                  Also date (default today), and per set: seconds, warmup, note.
                                  The same exercise and set number replaces the old one, so log again to correct.
  last "<exercise>" [n]           the last n times, set by set
  trend "<exercise>" [n]          best set and total for the last n times, oldest first
  recent [n]                      the last n workouts in full
  day <YYYY-MM-DD>                one day in full
  exercises [words]               names in the log, with how many sets
  remove <date> "<exercise>" <n>  delete one set

  --owner <name>                  whose log (default: whoever wears the glasses)`;

const home = process.env.IGLOO_HOME;
if (!home) throw new Error("IGLOO_HOME is not set; run this through `igloo workouts`");

function owner() {
  try {
    return JSON.parse(readFileSync(resolve(home, ".claude/glasses.json"), "utf8")).owner;
  } catch {
    throw new Error("say whose log with --owner");
  }
}

function run() {
  const { values, positionals: [command, ...args] } = parseArgs({ allowPositionals: true, options: { owner: { type: "string" } } });
  const name = values.owner ?? owner();
  if (!/^[a-z0-9-]+$/i.test(name)) throw new Error("--owner must be a plain name");
  const file = resolve(home, "memory", name, "workouts.csv");
  const rows = readLog(file);
  const many = (v, usual) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : usual);
  const today = new Date().toLocaleDateString("en-CA");
  const print = (lines) => (lines.length ? lines.join("\n") : "Nothing logged.");
  switch (command) {
    case "log": {
      const { rows: next, saved, replaced } = addSets(rows, JSON.parse(args[0] ?? ""), today);
      writeLog(file, next);
      const lines = [...Map.groupBy(saved, (s) => s.exercise)].map(([e, sets]) => `Saved ${e} set ${sets.map((s) => s.set).join(", ")}: ${describeSets(sets)}`);
      return print([...lines, ...(replaced ? [`(${replaced} replaced what was there)`] : [])]);
    }
    case "last": return print(lastTimes(rows, args[0] ?? "", many(args[1], 3)));
    case "trend": return print(trend(rows, args[0] ?? "", many(args[1], 12)));
    case "recent": return print(recent(rows, many(args[0], 3)));
    case "day": return print(recent(rows, 1, args[0] ?? today));
    case "exercises": return print(exercises(rows, args.join(" ")).map(([e, n]) => `${e} (${n})`));
    case "remove":
      writeLog(file, removeSet(rows, args[0], args[1] ?? "", Number(args[2])));
      return "Removed.";
    default: return USAGE;
  }
}

try {
  console.log(run());
} catch (e) {
  console.error(e instanceof SyntaxError ? `That isn't valid JSON: ${e.message}` : e.message);
  process.exitCode = 1;
}
