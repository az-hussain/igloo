/** Draws the picture screens on a canvas and cuts them into the tiles the lens accepts. */

import { clip, homeView, dayLine, agendaPage, countdown, clock } from "./view.js";

export const W = 576;
export const H = 228; // the strip has the rest
export const TILES = [[0, 0], [288, 0], [0, 114], [288, 114]];
const TONE = ["#585858", "#a8a8a8", "#ffffff"]; // brightness is importance
const LEFT = 16;
const RIGHT = 560;

const canvas = document.createElement("canvas");
canvas.width = W;
canvas.height = H;
const c = canvas.getContext("2d", { willReadFrequently: true });

function text(s, x, y, size, tone, { align = "left", max = 0, min = 16 } = {}) {
  c.fillStyle = TONE[tone];
  c.textAlign = align;
  const font = (px) => (c.font = `${px >= 40 ? 400 : 500} ${px}px "Avenir Next", system-ui, sans-serif`);
  font(size);
  if (max) while (size > min && c.measureText(s).width > max) font(--size);
  if (max && c.measureText(s).width > max) {
    let n = s.length;
    while (n > 4 && c.measureText(clip(s, n)).width > max) n--;
    s = clip(s, n);
  }
  c.fillText(s, x, y);
  return c.measureText(s).width;
}

function line(points, tone, width) {
  c.strokeStyle = TONE[tone];
  c.lineWidth = width;
  c.lineCap = c.lineJoin = "round";
  c.beginPath();
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.stroke();
}

function block(x, y, w, h, tone) {
  c.fillStyle = TONE[tone];
  c.fillRect(x, y, w, h);
}

function drawDay(day, y) {
  if (!day) return;
  line([[LEFT, y], [RIGHT, y]], 0, 1.5);
  for (const b of day.blocks) {
    block(LEFT + b.x, y - 3, b.w, 6, b.tone);
    if (b.label) text(b.label, LEFT + b.x, y + 25, 17, b.tone);
  }
  if (day.now !== null) line([[LEFT + day.now, y - 11], [LEFT + day.now, y + 11]], 2, 2.5);
}

/** Break into at most `max` lines; the last one holds the rest, for text() to clip. */
function wrap(s, width, size, max) {
  c.font = `500 ${size}px "Avenir Next", system-ui, sans-serif`;
  const lines = [""];
  for (const word of s.split(" ")) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && lines.length < max && c.measureText(longer).width > width) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

function checkbox(x, y, tone) {
  c.strokeStyle = TONE[tone];
  c.lineWidth = 2;
  c.beginPath();
  c.roundRect(x, y - 14, 14, 14, 3);
  c.stroke();
}

function drawBar({ fuse, fuseEnd, blocks, caption }, y) {
  line([[LEFT, y], [RIGHT, y]], 0, 1.5);
  if (fuse !== null) {
    const x = LEFT + Math.min(fuse, fuseEnd - 2);
    block(x, y - 3, LEFT + fuseEnd - x, 6, 2);
    line([[x, y - 11], [x, y + 11]], 2, 2.5);
  }
  for (const b of blocks) {
    block(LEFT + b.x, y - 6, b.w, 12, b.tone);
    if (b.label) text(b.label, LEFT + b.x, y + 28, 17, b.tone);
  }
  if (caption) text(caption, LEFT, y + 28, 17, 1);
}

function drawHome(home, now) {
  const v = homeView(home, now);
  const crowded = v.tasks.shown.length > 0;
  if (v.time) text(v.time, RIGHT, 26, 20, 1, { align: "right" });
  text(v.hero, LEFT - 2, 98, 78, 2, { max: crowded ? 290 : 540 });
  text(v.label, LEFT, 132, 25, v.urgent ? 2 : 1, { max: crowded ? 290 : 540 });
  let row = 0;
  let spare = 3 - v.tasks.shown.length - (v.tasks.more ? 1 : 0);
  v.tasks.shown.forEach((t, i) => {
    const lines = wrap(t, RIGHT - 350, 20, 1 + spare);
    spare -= lines.length - 1;
    checkbox(326, 68 + row * 31, i ? 0 : 1);
    for (const l of lines) text(l, 350, 68 + row++ * 31, 20, i ? 1 : 2, { max: RIGHT - 350, min: 20 });
  });
  if (v.tasks.more) text(`${v.tasks.more} more`, 350, 130, 17, 1);
  if (v.bar) drawBar(v.bar, 178);
}

/** Two minutes out: nothing else on screen, and the bar blinks at first. */
function drawAlert({ title, start }, now, blink) {
  const s = Math.max(0, Math.ceil((start - now) / 1000));
  text(s > 60 ? "2 min" : s ? "1 min" : "Now", LEFT - 2, 88, 78, 2);
  text(title, LEFT, 144, 40, 2, { max: 540 });
  line([[LEFT, 190], [RIGHT, 190]], 0, 1.5);
  if (!blink) block(LEFT, 184, (RIGHT - LEFT) * Math.max(0.02, Math.min(1, (start - now) / 120_000)), 12, 2);
}

function drawStat(s) {
  text(s.title, LEFT, 28, 21, 1, { max: 540 });
  const w = text(s.value, LEFT - 2, 122, 84, 2, { max: s.unit ? 400 : 540 });
  if (s.unit) text(s.unit, LEFT + w + 12, 122, 28, 1, { max: 540 - w - 12 });
  if (s.detail) text(s.detail, LEFT, 166, 25, 1, { max: 540 });
}

function drawTimer(s, now) {
  text(now < s.endsAt ? s.title : `${s.title} is done`, LEFT, 28, 21, 1, { max: 540 });
  text(countdown(s.endsAt, now), LEFT - 2, 130, 92, 2);
  const left = Math.max(0, Math.min(1, (s.endsAt - now) / (s.endsAt - s.startedAt || 1)));
  line([[LEFT, 176], [RIGHT, 176]], 0, 1.5);
  if (left) block(LEFT, 173, (RIGHT - LEFT) * left, 6, 1);
}

function drawChart(s) {
  text(s.title, LEFT, 28, 21, 1, { max: s.value ? 340 : 540 });
  if (s.value) text(s.value, RIGHT, 36, 36, 2, { align: "right", max: 190 });
  if (s.detail) text(s.detail, LEFT, 54, 18, 1, { max: 340 });
  const top = 74;
  const bottom = 192;
  const vals = s.points.map((p) => p.value);
  const bars = s.chart === "bar";
  const lo = bars ? Math.min(0, ...vals) : Math.min(...vals);
  const range = Math.max(...vals, bars ? 0 : -Infinity) - lo || 1;
  const y = (v) => bottom - ((v - lo) / range) * (bottom - top);
  const step = (RIGHT - LEFT) / (bars ? vals.length : Math.max(1, vals.length - 1));
  const x = (i) => LEFT + step * (bars ? i + 0.5 : i);
  line([[LEFT, y(bars ? 0 : lo)], [RIGHT, y(bars ? 0 : lo)]], 0, 1.5);
  if (bars) {
    const w = Math.min(54, step * 0.62);
    vals.forEach((v, i) => block(x(i) - w / 2, Math.min(y(v), y(0)), w, Math.max(2, Math.abs(y(v) - y(0))), i === vals.length - 1 ? 2 : 1));
  } else {
    line(vals.map((v, i) => [x(i), y(v)]), 1, 3);
    c.fillStyle = TONE[2];
    c.beginPath();
    c.arc(x(vals.length - 1), y(vals.at(-1)), 6, 0, 7);
    c.fill();
  }
  // As many labels as fit, always including the last
  let free = Infinity;
  for (let i = vals.length - 1; i >= 0; i--) {
    c.font = '500 17px "Avenir Next", system-ui, sans-serif';
    const w = c.measureText(s.points[i].label).width;
    const at = Math.max(LEFT + w / 2, Math.min(RIGHT - w / 2, x(i)));
    if (at + w / 2 > free) continue;
    text(s.points[i].label, at, 216, 17, i === vals.length - 1 ? 2 : 1, { align: "center" });
    free = at - w / 2 - 12;
  }
}

function drawAgenda(s, now) {
  const { next, pages, page, from, rows } = agendaPage(s, now);
  text(s.title, LEFT, 26, 21, 1, { max: 460 });
  if (pages > 1) text(`${page + 1}/${pages}`, RIGHT, 26, 20, 1, { align: "right" });
  drawDay(dayLine(s.events, now, 544, s.events[0].start), 56);
  rows.forEach((e, i) => {
    const tone = e.end <= now ? 0 : from + i === next ? 2 : 1;
    text(clock(e.start), LEFT, 122 + i * 31, 22, tone);
    text(e.title, LEFT + 84, 122 + i * 31, 22, tone, { max: 460 });
  });
}

const DRAW = { stat: drawStat, timer: drawTimer, chart: drawChart, agenda: drawAgenda };

/** @returns four { key, png } tiles; the key says whether a tile changed */
export async function tiles({ showing, screen, home, picture, alert, blink }, now) {
  c.fillStyle = "#000";
  c.fillRect(0, 0, W, H);
  if (alert) drawAlert(alert, now, blink);
  else if (showing === "home") drawHome(home, now);
  else if (screen.kind === "html") picture && c.drawImage(picture, 0, 0, W, H);
  else DRAW[screen.kind](screen, now);
  const out = [];
  for (const [x, y] of TILES) {
    const tile = document.createElement("canvas");
    tile.width = W / 2;
    tile.height = H / 2;
    tile.getContext("2d").drawImage(canvas, -x, -y);
    const key = tile.toDataURL("image/png");
    out.push({ key, png: Uint8Array.from(atob(key.slice(key.indexOf(",") + 1)), (ch) => ch.charCodeAt(0)) });
  }
  return out;
}

export const mirror = () => canvas;
