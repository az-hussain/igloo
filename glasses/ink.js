/** The canvas every picture screen is drawn on, and the few strokes they share. */

import { clip } from "./view.js";

export const W = 576;
export const H = 228; // the strip has the rest
export const TONE = ["#585858", "#a8a8a8", "#ffffff"]; // brightness is importance
export const LEFT = 16;
export const RIGHT = 560;

export const canvas = document.createElement("canvas");
canvas.width = W;
canvas.height = H;
export const c = canvas.getContext("2d", { willReadFrequently: true });

export function text(s, x, y, size, tone, { align = "left", max = 0, min = 16 } = {}) {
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

export function line(points, tone, width) {
  c.strokeStyle = TONE[tone];
  c.lineWidth = width;
  c.lineCap = c.lineJoin = "round";
  c.beginPath();
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.stroke();
}

export function block(x, y, w, h, tone, radius = 0) {
  c.fillStyle = TONE[tone];
  c.beginPath();
  c.roundRect(x, y, w, h, radius);
  c.fill();
}

/** Break into at most `max` lines; the last one holds the rest, for text() to clip. */
export function wrap(s, width, size, max) {
  c.font = `500 ${size}px "Avenir Next", system-ui, sans-serif`;
  const lines = [""];
  for (const word of s.split(" ")) {
    const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (lines.at(-1) && lines.length < max && c.measureText(longer).width > width) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

/** The first [size, lines] the words fit in, or the last one, clipped. */
export function fit(s, width, sizes) {
  for (const [size, max] of sizes) {
    const lines = wrap(s, width, size, Infinity);
    if (lines.length <= max) return { size, lines };
  }
  const [size, max] = sizes.at(-1);
  return { size, lines: wrap(s, width, size, max) };
}

/** Width of some words, without drawing them. */
export function measure(s, size) {
  c.font = `${size >= 40 ? 400 : 500} ${size}px "Avenir Next", system-ui, sans-serif`;
  return c.measureText(s).width;
}
