/** Draws the picture screens on a canvas and cuts them into the tiles the lens accepts. */

import { homeView, dayLine, agendaPage, stepOf, confirmPage, clock, setLoad, restLabel } from "./view.js";
import { canvas, c, W, H, TONE, LEFT, RIGHT, text, line, block, wrap, fit } from "./ink.js";
import { drawStat, drawStats, drawChart, drawGoal, drawWeather } from "./charts.js";

export { W, H };
export const TILES = [[0, 0], [288, 0], [0, 114], [288, 114]];

function drawDay(day, y) {
  if (!day) return;
  line([[LEFT, y], [RIGHT, y]], 0, 1.5);
  for (const b of day.blocks) {
    block(LEFT + b.x, y - 3, b.w, 6, b.tone);
    if (b.label) text(b.label, LEFT + b.x, y + 25, 17, b.tone);
  }
  if (day.now !== null) line([[LEFT + day.now, y - 11], [LEFT + day.now, y + 11]], 2, 2.5);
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
  if (v.time) topRight(v.time, 20, 1);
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

/** Words in the top right corner; whatever comes next goes to their left. */
let corner = RIGHT;
function topRight(s, size, tone) {
  corner -= text(s, corner, 26, size, tone, { align: "right" }) + 22;
}

/** Nothing else on screen, and the bar blinks at first. */
function drawAlert({ kind, title, start }, now, blink) {
  if (kind === "timer") {
    text("Done", LEFT - 2, 88, 78, 2);
    text(title, LEFT, 144, 40, 2, { max: 540 });
    if (!blink) block(LEFT, 184, RIGHT - LEFT, 12, 2);
    return;
  }
  const s = Math.max(0, Math.ceil((start - now) / 1000));
  text(s > 60 ? "2 min" : s ? "1 min" : "Now", LEFT - 2, 88, 78, 2);
  text(title, LEFT, 144, 40, 2, { max: 540 });
  line([[LEFT, 190], [RIGHT, 190]], 0, 1.5);
  if (!blink) block(LEFT, 184, (RIGHT - LEFT) * Math.max(0.02, Math.min(1, (start - now) / 120_000)), 12, 2);
}

function drawAgenda(s, now) {
  const { next, pages, page, from, rows } = agendaPage(s, now);
  text(s.title, LEFT, 26, 21, 1, { max: 280 });
  if (pages > 1) topRight(`${page + 1}/${pages}`, 20, 1);
  drawDay(dayLine(s.events, now, 544, s.events[0].start), 56);
  rows.forEach((e, i) => {
    const tone = e.end <= now ? 0 : from + i === next ? 2 : 1;
    text(clock(e.start), LEFT, 122 + i * 31, 22, tone);
    text(e.title, LEFT + 84, 122 + i * 31, 22, tone, { max: 460 });
  });
}

function drawSteps(s) {
  const { at, of, now, next } = stepOf(s);
  text(s.title, LEFT, 26, 21, 1, { max: 260 });
  topRight(`${at + 1} of ${of}`, 20, 1);
  const slot = (RIGHT - LEFT) / of;
  const gap = Math.min(6, slot / 4);
  for (let i = 0; i < of; i++) block(LEFT + i * slot, 42, slot - gap, 5, i < at ? 1 : i === at ? 2 : 0, 2);
  const { size, lines } = fit(now, 544, [[36, 2], [30, 3], [25, 4], [21, 5]]);
  lines.forEach((l, i) => text(l, LEFT, 94 + (i * size * 7) / 6, size, 2, { max: 544 }));
  if (next) text(`Next: ${next}`, LEFT, 218, 19, 1, { max: 544, min: 19 });
}

function drawSets(s, now) {
  text(s.title, LEFT, 26, 21, 1, { max: 330 });
  const label = restLabel(s, now);
  topRight(label, 21, label.startsWith("Round") ? 1 : 2);
  const slot = (RIGHT - LEFT) / s.rounds;
  for (let i = 0; i < s.rounds; i++) block(LEFT + i * slot, 42, slot - 6, 5, i < s.round - 1 ? 1 : i === s.round - 1 ? 2 : 0, 2);
  const width = s.exercises.length > 1 ? MIDDLE - GUTTER - LEFT : RIGHT - LEFT;
  if (s.exercises.length > 1) line([[MIDDLE, 66], [MIDDLE, 188]], 0, 1.5);
  s.exercises.forEach((e, i) => {
    const x = i ? MIDDLE + GUTTER : LEFT;
    text(e.name, x, 84, 23, 1, { max: width, min: 18 });
    text(setLoad(e), x - 1, 146, 58, 2, { max: width, min: 30 });
    if (e.last) text(`Last ${e.last}`, x, 180, 20, 1, { max: width });
  });
  if (s.next) text(`Next: ${s.next}`, LEFT, 218, 19, 1, { max: 544, min: 17 });
}

function drawConfirm(s) {
  const { lines, big, page, pages } = confirmPage(s);
  const [size, step] = big ? [30, 38] : [23, 30];
  text(s.title, LEFT, 26, 21, 1, { max: 460 });
  if (pages > 1) text(`${page + 1}/${pages}`, RIGHT, 26, 20, 1, { align: "right" });
  block(LEFT, 44, 4, lines.length * step + 2, 2, 2);
  lines.forEach((l, i) => text(l, 34, 44 + step * (i + 0.76), size, 2, { max: 526, min: 8 }));
  text(page < pages - 1 ? 'Say "more" for the rest' : 'Say "yes", or what to change', LEFT, 221, 20, 1);
}

const MIDDLE = 288;
const GUTTER = 18;

function drawPair({ left, right }) {
  line([[MIDDLE, 14], [MIDDLE, 214]], 0, 1.5);
  DRAW[left.kind](left, { l: LEFT, r: MIDDLE - GUTTER });
  DRAW[right.kind](right, { l: MIDDLE + GUTTER, r: RIGHT });
}

const DRAW = {
  stat: drawStat, stats: drawStats, chart: drawChart, goal: drawGoal, pair: drawPair,
  agenda: drawAgenda, weather: drawWeather, steps: drawSteps, sets: drawSets, confirm: drawConfirm,
};

/** Screens with room in the top right corner for a timer; on the rest it goes on the strip. */
export const hasCorner = (showing, screen) => showing === "home" || ["steps", "agenda", "sets"].includes(screen?.kind);

/** @returns four { key, png } tiles; the key says whether a tile changed */
export async function tiles({ showing, screen, home, picture, alert, blink, timer }, now) {
  corner = RIGHT;
  c.fillStyle = "#000";
  c.fillRect(0, 0, W, H);
  if (alert) drawAlert(alert, now, blink);
  else if (showing === "home") drawHome(home, now);
  else if (screen.kind === "html") picture && c.drawImage(picture, 0, 0, W, H);
  else if (["agenda", "sets"].includes(screen.kind)) DRAW[screen.kind](screen, now);
  else DRAW[screen.kind](screen);
  if (timer && !alert) topRight(timer, 20, 2);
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
