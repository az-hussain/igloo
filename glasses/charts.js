/** Numbers and charts. Each draws across the whole lens, or in half of it when paired. */

import { amount, shares } from "./view.js";
import { c, TONE, LEFT, RIGHT, text, line, block, measure, fit } from "./ink.js";

const FULL = { l: LEFT, r: RIGHT };
const SHADES = ["#ffffff", "#bbbbbb", "#888888", "#666666", "#4c4c4c"];
const isHalf = ({ l, r }) => r - l < 300;

export function drawStat(s, b = FULL) {
  const w = b.r - b.l;
  text(s.title, b.l, 28, 21, 1, { max: w });
  if (isHalf(b)) {
    text(s.value, b.l - 2, 112, 68, 2, { max: w, min: 24 });
    if (s.unit) text(s.unit, b.l, 146, 23, 1, { max: w });
    if (s.detail) text(s.detail, b.l, s.unit ? 178 : 150, 20, 1, { max: w });
    return;
  }
  // Beside the number if both fit, otherwise under it; centered either way
  const beside = [s.unit && { t: s.unit, size: 34, tone: 1 }, ...(s.detail ? fit(s.detail, 210, [[25, 2], [21, 3]]).lines.map((t) => ({ t, size: 23, tone: 1 })) : [])].filter(Boolean);
  const side = beside.length ? Math.min(210, Math.max(...beside.map((l) => measure(l.t, l.size)))) : 0;
  const gap = side ? 26 : 0;
  let size = 132;
  while (size > 96 && measure(s.value, size) > w - side - gap) size -= 4;
  const wide = measure(s.value, size);
  if (wide <= w - side - gap) {
    const x = b.l + (w - wide - gap - side) / 2;
    text(s.value, x, 130 + size * 0.35, size, 2);
    const steps = beside.map((l) => l.size + 8);
    let y = 130 - steps.reduce((n, h) => n + h, 0) / 2;
    beside.forEach((l, i) => text(l.t, x + wide + gap, (y += steps[i]) - 8, l.size, l.tone, { max: 211 }));
    return;
  }
  const mid = (b.l + b.r) / 2;
  text(s.value, mid, 136, 96, 2, { align: "center", max: w, min: 40 });
  text([s.unit, s.detail].filter(Boolean).join(", "), mid, 184, 25, 1, { align: "center", max: w });
}

export function drawStats({ title, stats }) {
  if (stats.length === 4) {
    line([[288, 14], [288, 92]], 0, 1.5);
    line([[288, 136], [288, 214]], 0, 1.5);
    line([[LEFT, 108], [RIGHT, 108]], 0, 1.5);
    stats.forEach((s, i) => {
      const x = i % 2 ? 306 : LEFT;
      const y = i > 1 ? 122 : 0;
      text(s.label, x, y + 26, 19, 1, { max: 254 });
      const w = text(s.value, x - 1, y + 76, 50, 2, { max: s.detail ? 170 : 254 });
      if (s.detail) text(s.detail, x + w + 11, y + 76, 19, 1, { max: 254 - w - 11, min: 15 });
    });
    return;
  }
  text(title, LEFT, 28, 21, 1, { max: 544 });
  const slot = (RIGHT - LEFT + 18) / stats.length;
  stats.forEach((s, i) => {
    const x = LEFT + i * slot;
    const max = slot - 36;
    if (i) line([[x - 18, 62], [x - 18, 194]], 0, 1.5);
    text(s.label, x, 80, 20, 1, { max });
    text(s.value, x - 1, 142, 60, 2, { max, min: 24 });
    text(s.detail, x, 180, 20, 1, { max });
  });
}

function arc(x, y, r, width, from, to, color) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "butt";
  c.beginPath();
  c.arc(x, y, r, from * 2 * Math.PI - Math.PI / 2, to * 2 * Math.PI - Math.PI / 2);
  c.stroke();
}

export function drawGoal(s, b = FULL) {
  const half = isHalf(b);
  const [x, y, r, w] = half ? [(b.l + b.r) / 2, 112, 60, 11] : [b.l + 98, 114, 86, 14];
  arc(x, y, r, w, 0, 1, TONE[0]);
  arc(x, y, r, w, 0, Math.min(1, s.percent / 100), TONE[2]);
  text(`${Math.round(s.percent)}%`, x, y + (half ? 11 : 15), half ? 32 : 46, 2, { align: "center", max: r * 1.6 });
  const below = [s.value, s.unit].filter(Boolean).join(" ") || s.detail;
  if (half) {
    text(s.title, b.l, 26, 20, 1, { max: b.r - b.l });
    if (below) text(below, x, 212, 22, 2, { align: "center", max: b.r - b.l });
    return;
  }
  const at = b.l + 230;
  text(s.title, at, s.value ? 62 : 104, 21, 1, { max: b.r - at });
  if (s.value) {
    const used = text(s.value, at - 2, 116, 48, 2, { max: s.unit ? 200 : b.r - at });
    if (s.unit) text(s.unit, at + used + 10, 116, 22, 1, { max: b.r - at - used - 10 });
  }
  if (s.detail) text(s.detail, at, s.value ? 158 : 138, 20, 1, { max: b.r - at });
}

/** Headline number, then what it is. @returns where the drawing can start */
function heading(s, b) {
  const w = b.r - b.l;
  if (isHalf(b)) {
    text(s.title, b.l, 26, 20, 1, { max: w });
    const used = s.value ? text(s.value, b.l - 1, 68, 42, 2, { max: s.detail ? w * 0.55 : w }) + 10 : 0;
    if (s.detail) text(s.detail, b.l + used, s.value ? 68 : 52, 17, 1, { max: w - used, min: 14 });
    return s.value ? 96 : s.detail ? 76 : 56;
  }
  if (!s.value) {
    text(s.title, b.l, 28, 21, 1, { max: w });
    if (s.detail) text(s.detail, b.l, 54, 19, 1, { max: w });
    return s.detail ? 82 : 60;
  }
  const at = b.l + text(s.value, b.l - 2, 60, 62, 2, { max: 260 }) + 14;
  text(s.title, at, s.detail ? 34 : 60, 20, 1, { max: b.r - at });
  if (s.detail) text(s.detail, at, 60, 20, 2, { max: b.r - at });
  return 92;
}

/** Labels under the axis: every one, or evenly every few, counting back from the last. */
function axisLabels(points, x, b, bright) {
  const spots = points.map(({ label }, i) => {
    const w = measure(label, 17);
    return { label, w, at: Math.max(b.l + w / 2, Math.min(b.r - w / 2, x(i))), i };
  }).reverse();
  for (let every = 1; every <= spots.length; every++) {
    const some = spots.filter((s, n) => n % every === 0);
    if (some.some((s, n) => n && s.at + s.w / 2 + 10 > some[n - 1].at - some[n - 1].w / 2)) continue;
    return some.forEach((s) => s.label && text(s.label, s.at, 218, 17, s.i === bright ? 2 : 1, { align: "center" }));
  }
}

/** A smooth line through every point that never rises above or dips below the data. */
function curve(p, tone, width, dash = []) {
  const n = p.length;
  const slope = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0]));
  const at = p.map((_, i) => {
    const [a, d] = [slope[i - 1] ?? slope[i], slope[i] ?? slope[i - 1]];
    return a * d <= 0 ? 0 : (2 * a * d) / (a + d);
  });
  c.strokeStyle = TONE[tone];
  c.lineWidth = width;
  c.lineCap = "round";
  c.setLineDash(dash);
  c.beginPath();
  c.moveTo(...p[0]);
  for (let i = 0; i < n - 1; i++) {
    const h = (p[i + 1][0] - p[i][0]) / 3;
    c.bezierCurveTo(p[i][0] + h, p[i][1] + at[i] * h, p[i + 1][0] - h, p[i + 1][1] - at[i + 1] * h, ...p[i + 1]);
  }
  c.stroke();
  c.setLineDash([]);
}

function dot([x, y], tone) {
  for (const [r, color] of [[10, "#000"], [6, TONE[tone]]]) {
    c.fillStyle = color;
    c.beginPath();
    c.arc(x, y, r, 0, 7);
    c.fill();
  }
}

const INK = [[2, 3.5], [1, 3], [1, 2.5, [2, 8]]]; // tone, width and dashes for each line

/** Two or three lines, each named where it ends. */
function drawLines(s, b) {
  const half = isHalf(b);
  const top = heading(s, b);
  const bottom = 188;
  const size = half ? 15 : 17;
  const names = Math.min(half ? 76 : 140, Math.max(...s.series.map((l) => measure(l.name, size))));
  const [left, right] = [b.l + 2, b.r - names - 16];
  const all = s.series.flatMap((l) => l.values);
  const lo = Math.min(...all);
  const range = Math.max(...all) - lo;
  const x = (i) => (s.labels.length > 1 ? left + ((right - left) * i) / (s.labels.length - 1) : left + 6);
  const y = (v) => (range ? bottom - ((v - lo) / range) * (bottom - top) : (top + bottom) / 2);
  const ends = s.series.map(({ name, values }, i) => ({ name, i, x: x(values.length - 1), y: y(values.at(-1)) }));
  [...s.series.entries()].reverse().forEach(([i, { values }]) => {
    const [tone, width, dash] = INK[i];
    if (values.length > 1) curve(values.map((v, k) => [x(k), y(v)]), tone, width, dash);
    dot([ends[i].x, ends[i].y], tone);
  });
  const early = ends.filter((e) => e.x < right - 1);
  for (const e of early) {
    c.fillStyle = "#000"; // the other lines run on behind it
    c.fillRect(e.x + 10, e.y - 10 - size, measure(e.name, size) + 8, size + 7);
    text(e.name, e.x + 14, e.y - 10, size, INK[e.i][0], { max: names + 1, min: 13 });
  }
  // Nudge names apart when lines finish close together
  const order = ends.filter((e) => !early.includes(e)).sort((p, q) => p.y - q.y);
  const gap = size + 3;
  order.forEach((e, i) => (e.at = Math.max(e.y, i ? order[i - 1].at + gap : top)));
  for (let i = order.length - 1, floor = bottom + 4; i >= 0; i--, floor -= gap) order[i].at = Math.min(order[i].at, floor);
  for (const e of order) text(e.name, b.r, e.at + 6, size, INK[e.i][0], { align: "right", max: names + 1, min: 13 });
  axisLabels(s.labels.map((label) => ({ label })), x, { l: b.l, r: right + 20 }, -1);
}

/** Which shade is which. Beside the heading, or under it in half width. @returns where the drawing can start */
function headingWithKey(s, b, order) {
  if (isHalf(b)) {
    const y = heading(s, b) + 2;
    const slot = (b.r - b.l) / order.length;
    order.forEach((i, n) => {
      block(b.l + n * slot, y - 10, 10, 10, SERIES[i], 2);
      text(s.series[i].name, b.l + n * slot + 15, y, 15, 1, { max: slot - 20, min: 12 });
    });
    return y + 18;
  }
  const w = Math.min(150, Math.max(...s.series.map((l) => measure(l.name, 17))));
  order.forEach((i, n) => {
    block(b.r - w - 20, 14 + n * 22, 12, 12, SERIES[i], 2);
    text(s.series[i].name, b.r - w, 26 + n * 22, 17, 1, { max: w + 1 });
  });
  return Math.max(heading(s, { l: b.l, r: b.r - w - 36 }), 18 + order.length * 22);
}

const SERIES = [2, 1, 0]; // tones

function drawGroups(s, b) {
  const step = (b.r - b.l) / s.labels.length;
  const w = Math.min(48, step * 0.36);
  const all = s.series.flatMap((l) => l.values);
  const size = 16;
  const named = Math.max(...all.map((v) => measure(amount(v, s.unit), size))) < step / 2 - 3;
  const top = headingWithKey(s, b, [0, 1]) + (named ? 14 : 0);
  const lo = Math.min(0, ...all);
  const range = Math.max(0, ...all) - lo || 1;
  const bottom = 192;
  const y = (v) => bottom - ((v - lo) / range) * (bottom - top);
  const mid = (i) => b.l + step * (i + 0.5);
  s.series.forEach(({ values }, n) => values.forEach((v, i) => {
    const x = mid(i) + (n ? 1.5 : -1.5 - w);
    const [from, to] = [Math.min(y(v), y(0)), Math.max(y(v), y(0))];
    if (to - from >= 1) block(x, from, w, to - from, SERIES[n], v > 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]);
    if (!named) return;
    // Over its bar, moved out if it would run into the other one's number
    const out = Math.max(w / 2 + 1.5, measure(amount(v, s.unit), size) / 2 + 2);
    text(amount(v, s.unit), mid(i) + (n ? out : -out), from - 6, size, SERIES[n], { align: "center" });
  }));
  line([[b.l, y(0)], [b.r, y(0)]], 0, 1.5);
  axisLabels(s.labels.map((label) => ({ label })), mid, b, -1);
}

function drawStack(s, b) {
  const totals = s.labels.map((_, i) => s.series.reduce((n, l) => n + l.values[i], 0));
  const step = (b.r - b.l) / s.labels.length;
  const w = Math.min(64, step * 0.66);
  const names = totals.map((v) => amount(v, s.unit));
  const named = Math.max(...names.map((n) => measure(n, 18))) < step - 4;
  const top = headingWithKey(s, b, s.series.map((_, i) => i).reverse()) + (named ? 14 : 0); // key reads top down, like the stack
  const bottom = 192;
  const scale = (bottom - top) / (Math.max(...totals) || 1);
  const mid = (i) => b.l + step * (i + 0.5);
  totals.forEach((total, i) => {
    let at = bottom;
    s.series.forEach(({ values }, n) => {
      const h = values[i] * scale;
      if (h >= 1) block(mid(i) - w / 2, at - h, w, h > 4 ? h - 2 : h, SERIES[n]);
      at -= h;
    });
    if (named) text(names[i], mid(i), at - 7, 18, 1, { align: "center" });
  });
  line([[b.l, bottom], [b.r, bottom]], 0, 1.5);
  axisLabels(s.labels.map((label) => ({ label })), mid, b, -1);
}

function drawLine(s, b) {
  if (s.series) return drawLines(s, b);
  const top = heading(s, b);
  const bottom = 188;
  const vals = s.points.map((p) => p.value);
  const before = s.previous ?? [];
  const name = before.length && !isHalf(b) ? s.previousLabel : "";
  const room = { l: b.l + 2, r: b.r - (name ? measure(name, 17) + 14 : 8) };
  const lo = Math.min(...vals, ...before);
  const range = Math.max(...vals, ...before) - lo;
  const n = Math.max(vals.length, before.length); // this week so far, against all of last week
  const x = (i) => (n > 1 ? room.l + ((room.r - room.l) * i) / (n - 1) : room.l + 6);
  const y = (v) => (range ? bottom - ((v - lo) / range) * (bottom - top) : (top + bottom) / 2);
  const path = (list) => list.map((v, i) => [x(i), y(v)]);
  if (before.length > 1) curve(path(before), 0, 2, [2, 7]);
  if (name) text(name, b.r, Math.min(bottom, y(before.at(-1)) + 6), 17, 1, { align: "right" });
  if (vals.length > 1) curve(path(vals), 2, 3.5);
  dot([x(vals.length - 1), y(vals.at(-1))], 2);
  axisLabels(s.points, x, { l: b.l, r: b.r }, vals.length - 1);
}

function drawBars(s, b) {
  if (s.series) return drawGroups(s, b);
  const vals = s.points.map((p) => p.value);
  const step = (b.r - b.l) / vals.length;
  const w = Math.min(64, step * 0.66);
  const x = (i) => b.l + step * (i + 0.5);
  const names = vals.map((v) => amount(v, s.unit));
  const named = vals.length <= 10 && Math.max(...names.map((n) => measure(n, 18))) < step - 4;
  const top = heading(s, b) + (named ? 14 : 0);
  const lo = Math.min(0, ...vals);
  const range = Math.max(0, ...vals) - lo || 1;
  const bottom = 192;
  const y = (v) => bottom - ((v - lo) / range) * (bottom - top);
  const best = vals.lastIndexOf(Math.max(...vals));
  vals.forEach((v, i) => {
    const h = Math.abs(y(v) - y(0));
    const tone = i === best ? 2 : 0;
    if (h >= 1) block(x(i) - w / 2, Math.min(y(v), y(0)), w, h, tone, v > 0 ? [5, 5, 0, 0] : [0, 0, 5, 5]);
    if (named) text(names[i], x(i), Math.min(y(v), y(0)) - 7, 18, i === best ? 2 : 1, { align: "center" });
  });
  line([[b.l, y(0)], [b.r, y(0)]], 0, 1.5);
  axisLabels(s.points, x, b, best);
}

function drawDonut(s, b) {
  const half = isHalf(b);
  const { total, parts } = shares(s.points, half ? 4 : 5);
  const [x, y, r, w] = half ? [b.l + 60, 128, 48, 13] : [b.l + 98, 114, 85, 18];
  const gap = parts.length > 1 ? 0.006 : 0;
  let from = 0;
  parts.forEach((p, i) => {
    const to = from + p.share;
    // A sliver still gets a mark
    arc(x, y, r, w, from + gap, Math.max(from + gap + 0.004, to - gap), SHADES[i]);
    from = to;
  });
  text(s.value || amount(total, s.unit), x, y + (half ? 8 : 15), half ? 24 : 44, 2, { align: "center", max: r * 1.5, min: 14 });
  const at = half ? b.l + 130 : b.l + 232;
  text(s.title, half ? b.l : at, 28, half ? 20 : 21, 1, { max: b.r - (half ? b.l : at) });
  const step = half ? 32 : parts.length > 4 ? 34 : 40;
  const first = (half ? 128 : 126) - ((parts.length - 1) * step) / 2 + 8;
  parts.forEach((p, i) => {
    const row = first + i * step;
    const pct = `${Math.round(p.share * 100) || "<1"}%`;
    c.fillStyle = SHADES[i];
    c.fillRect(at, row - 16, 4, 20);
    if (half) return text(p.label || pct, at + 13, row, 19, i ? 1 : 2, { max: b.r - at - 13, min: 15 });
    text(pct, b.r, row, 19, 1, { align: "right" });
    const value = amount(p.value, s.unit);
    text(value, b.r - 58, row, 22, i ? 1 : 2, { align: "right" });
    text(p.label, at + 16, row, 22, i ? 1 : 2, { max: b.r - 58 - measure(value, 22) - 12 - at - 16 });
  });
}

function drawRanked(s, b) {
  const half = isHalf(b);
  const sorted = [...s.points].sort((p, q) => q.value - p.value);
  const rows = sorted.slice(0, half ? 3 : 5);
  const more = sorted.length > rows.length ? `${sorted.length - rows.length} more` : "";
  text(s.title, b.l, 26, half ? 20 : 21, 1, { max: b.r - b.l - (more ? 80 : 0) - (!half && s.value ? 150 : 0) });
  const w = more ? text(more, b.r, 26, 17, 1, { align: "right" }) + 14 : 0;
  if (!half && s.value) text(s.value, b.r - w, 30, 30, 2, { align: "right", max: 140 });
  const names = rows.map((p) => amount(p.value, s.unit));
  const wide = Math.max(...names.map((n) => measure(n, 22)));
  const label = Math.min(210, Math.max(...rows.map((p) => measure(p.label, 22))));
  const [x, end] = half ? [b.l, b.r] : [b.l + label + 16, b.r - wide - 16];
  rows.forEach((p, i) => {
    const tone = i ? 1 : 2;
    const row = half ? 66 + i * 58 : 70 + (i * 144) / Math.max(3, rows.length - 1);
    const bar = half ? row + 12 : row - 12;
    text(p.label, b.l, row, half ? 20 : 22, tone, { max: half ? b.r - b.l - wide - 10 : label + 1 });
    text(names[i], b.r, row, half ? 20 : 22, tone, { align: "right" });
    line([[x + 1, bar + 4], [end - 1, bar + 4]], 0, 1.5);
    if (p.value > 0) block(x, bar, Math.max(8, ((end - x) * p.value) / rows[0].value), 8, tone, 4);
  });
}

const CHARTS = { line: drawLine, bar: drawBars, stacked: drawStack, donut: drawDonut, ranked: drawRanked };
export const drawChart = (s, b = FULL) => CHARTS[s.chart](s, b);

const shortHour = (h) => `${((h + 11) % 12) + 1}${h < 12 ? "a" : "p"}`;

/** Now on the left, the next twelve hours on the right, and the one thing that matters along the bottom. */
export function drawWeather({ title, now, feels, high, low, sky, hours, headline }) {
  text(title, LEFT, 26, 20, 1, { max: 200 });
  text(`${now}°`, LEFT - 3, 104, 88, 2, { max: 210 });
  text(`${sky}, feels ${feels}°`, LEFT, 138, 20, 2, { max: 212 });
  text(`High ${high}°   Low ${low}°`, LEFT, 166, 19, 1, { max: 205 });

  const [left, right, top, bottom] = [262, RIGHT - 14, 44, 100];
  const temps = hours.map((h) => h.temp);
  const [lo, hi] = [Math.min(...temps), Math.max(...temps)];
  const step = (right - left) / (hours.length - 1);
  const x = (i) => left + i * step;
  const y = (t) => (hi > lo ? bottom - ((t - lo) / Math.max(hi - lo, 6)) * (bottom - top) : (top + bottom) / 2);
  curve(hours.map((h, i) => [x(i), y(h.temp)]), 2, 3.5);
  dot([x(0), y(temps[0])], 2);
  const floor = 150;
  hours.forEach((h, i) => {
    const tall = (h.chance / 100) * 34;
    if (tall >= 2 && i < hours.length - 1) block(x(i) + 1.5, floor - tall, step - 3, tall, h.chance >= 40 ? 2 : 1, 2);
  });
  line([[left, floor], [right, floor]], 0, 1.5);
  hours.forEach((h, i) => {
    if (i % 3) return;
    const at = { align: "center" };
    // Clear of the line where it slopes past the number
    const beside = [hours[i - 1], hours[i + 1]].map((n) => (n ? (y(n.temp) + y(h.temp) * 0.4) / 1.4 : Infinity));
    text(`${h.temp}°`, x(i), Math.min(y(h.temp), ...beside) - 12, 18, 1, at);
    text(i ? shortHour(h.hour) : "Now", x(i), floor + 22, 17, 1, at);
  });
  text(headline, LEFT, 215, 27, 2, { max: RIGHT - LEFT });
}
