// The colour maths for Eclipse's Edit panel, in the browser.
//
// It is the SAME maths figure_tools.py uses in Blender (apply_colours: turn the hue, scale the
// saturation and the brightness, in HSV), so what you see in the live preview is what you get.

import type { EclipseEdits } from "@/features/eclipse/config";

type Colour = Pick<EclipseEdits, "hue" | "saturation" | "brightness">;

export const changesColour = (e: Colour) => Math.abs(e.hue) >= 0.5 || Math.abs(e.saturation - 1) >= 0.01 || Math.abs(e.brightness - 1) >= 0.01;

/** One pixel, 0..255 in, 0..255 out. */
export function shiftPixel(r: number, g: number, b: number, e: Colour): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const diff = mx - mn;
  let h = 0;
  if (diff > 1e-6) {
    if (mx === r) h = (g - b) / diff;
    else if (mx === g) h = 2 + (b - r) / diff;
    else h = 4 + (r - g) / diff;
    h = (((h / 6) % 1) + 1) % 1;
  }
  let s = mx > 1e-6 ? diff / mx : 0;
  let v = mx;

  h = (((h + e.hue / 360) % 1) + 1) % 1;
  s = Math.min(1, Math.max(0, s * e.saturation));
  v = Math.min(1, Math.max(0, v * e.brightness));

  const i = Math.floor(h * 6) % 6;
  const f = h * 6 - Math.floor(h * 6);
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  const [R, G, B] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][i];
  return [Math.round(R * 255), Math.round(G * 255), Math.round(B * 255)];
}

/** Recolour a whole picture's pixels (RGBA bytes) into a new array. */
export function shiftPixels(data: Uint8ClampedArray, e: Colour): Uint8ClampedArray {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = shiftPixel(data[i], data[i + 1], data[i + 2], e);
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = data[i + 3];
  }
  return out;
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;

/** The picture's main colours, most common first (for the before → after swatches). */
export function mainColours(data: Uint8ClampedArray, count = 6): [number, number, number][] {
  // Group similar colours into buckets (32 levels per channel), skipping see-through pixels,
  // then take the average colour of the biggest buckets.
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 16) {
    if (data[i + 3] < 128) continue;
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const bucket = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bucket.n++;
    bucket.r += data[i];
    bucket.g += data[i + 1];
    bucket.b += data[i + 2];
    buckets.set(key, bucket);
  }
  const picked: [number, number, number][] = [];
  for (const b of [...buckets.values()].sort((x, y) => y.n - x.n)) {
    const c: [number, number, number] = [Math.round(b.r / b.n), Math.round(b.g / b.n), Math.round(b.b / b.n)];
    // Skip colours too close to one already picked, so the swatches show different colours.
    if (picked.some((p) => Math.abs(p[0] - c[0]) + Math.abs(p[1] - c[1]) + Math.abs(p[2] - c[2]) < 60)) continue;
    picked.push(c);
    if (picked.length >= count) break;
  }
  return picked;
}

export const toHex = (c: [number, number, number]) => hex(c[0], c[1], c[2]);
