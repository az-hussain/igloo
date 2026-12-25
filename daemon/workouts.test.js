import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addSets, exercises, lastTimes, readLog, recent, removeSet, trend, writeLog } from "./workouts.js";

const TODAY = "2026-12-28";
const PRESS = "Incline Bench Press (Dumbbell)";
const put = (rows, sets, more = {}) => addSets(rows, { workout: "Upper", sets, new: true, ...more }, TODAY).rows;
const press = (set, weight, reps) => ({ exercise: PRESS, set, weight, reps });

test("sets survive the file, commas and quotes included", () => {
  const file = join(mkdtempSync(join(tmpdir(), "workouts-")), "a/log.csv");
  assert.deepEqual(readLog(file), []);
  const rows = put([], [{ ...press(1, 12.5, 8), note: 'slow, "paused"' }, { exercise: "Plank", set: 1, seconds: 60 }, { ...press(1, 20, 10), warmup: true }]);
  writeLog(file, rows);
  assert.deepEqual(readLog(file), rows);
  assert.equal(rows.length, 3, "a warm-up doesn't replace the first working set");
});

test("a damaged log is refused, not overwritten", () => {
  const file = join(mkdtempSync(join(tmpdir(), "workouts-")), "log.csv");
  writeFileSync(file, "something else\n1,2\n");
  assert.throws(() => readLog(file), /not touching/);
  assert.equal(readFileSync(file, "utf8"), "something else\n1,2\n");
});

test("logging the same set again corrects it", () => {
  let rows = put([], [press(1, 40, 8), press(2, 40, 8)]);
  const { rows: next, replaced } = addSets(rows, { workout: "Upper", sets: [press(2, 40, 6)] }, TODAY);
  assert.equal(replaced, 1);
  assert.deepEqual(lastTimes(next, PRESS), [`${TODAY}: 40 lb x 8, 6`]);
  rows = removeSet(next, TODAY, PRESS.toLowerCase(), 1);
  assert.deepEqual(lastTimes(rows, PRESS), [`${TODAY}: 40 lb x 6`]);
  assert.throws(() => removeSet(rows, TODAY, PRESS, 1), /nothing logged/);
});

test("a name that isn't in the log is questioned, and case doesn't split a history", () => {
  const rows = put([], [press(1, 40, 8)]);
  assert.throws(() => addSets(rows, { workout: "Upper", sets: [{ exercise: "Incline press", set: 1, reps: 8 }] }, TODAY), /Did you mean: Incline Bench Press/);
  assert.equal(put(rows, [{ exercise: PRESS.toUpperCase(), set: 2, weight: 40, reps: 8 }]).at(-1).exercise, PRESS);
  assert.throws(() => lastTimes(rows, "Squat"), /isn't in the log/);
});

test("nonsense is refused", () => {
  const bad = (set, more, why) => assert.throws(() => put([], [set], more), why);
  bad(press(1, 40, 8.5), {}, /whole number/);
  bad(press(1, -5, 8), {}, /weight/);
  bad(press(1, "40", 8), {}, /weight/);
  bad({ exercise: PRESS, reps: 8 }, {}, /set number/);
  bad({ exercise: PRESS, set: 1, weight: 40 }, {}, /reps or seconds/);
  bad(press(1, 40, 8), { date: "2026-12-29" }, /hasn't happened/);
  bad(press(1, 40, 8), { date: "Dec 28" }, /YYYY-MM-DD/);
  bad(press(1, 40, 8), { workout: "" }, /workout is required/);
});

test("trend picks the best set, and counts reps when there's no weight", () => {
  let rows = put([], [press(1, 40, 8), press(2, 45, 5), { ...press(1, 90, 5), warmup: true }], { date: "2026-12-20" });
  rows = put(rows, [press(1, 45, 8), { exercise: "Pull Up", set: 1, reps: 9 }, { exercise: "Pull Up", set: 2, reps: 10 }]);
  assert.deepEqual(trend(rows, PRESS), [
    "2026-12-20: best 45 lb x 5, est. one-rep max 53 lb, total 545 lb",
    "2026-12-28: best 45 lb x 8, est. one-rep max 57 lb, total 360 lb",
  ]);
  assert.deepEqual(trend(rows, "pull up"), ["2026-12-28: best bodyweight x 10, total 19 reps"]);
});

test("recent workouts, latest first, and a late entry lands on its day", () => {
  let rows = put([], [press(1, 45, 8)]);
  rows = put(rows, [press(1, 40, 8), press(2, 45, 5)], { date: "2026-12-20", workout: "Full" });
  assert.deepEqual(recent(rows), [`2026-12-28 Upper (1 set)\n  ${PRESS}: 45 lb x 8`, `2026-12-20 Full (2 sets)\n  ${PRESS}: 40 lb x 8; 45 lb x 5`]);
  assert.equal(recent(rows, 1, "2026-12-20").length, 1);
  assert.deepEqual(exercises(rows, "bench incline"), [[PRESS, 3]]);
});
