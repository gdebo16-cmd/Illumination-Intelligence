// features/aether/edit.ts - the sums the page needs while something is dragged: where a shape's
// handles are, what a shape becomes when one is pulled, and what a point or a moving box snaps to.
// No React and no page in here: numbers in, numbers out, so each can be reasoned about alone.

import { boundsOf, centreOf, SIZE, type Shape } from './config';

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A point turned about a middle by so many degrees, clockwise (the way SVG turns). */
export function turned(p: Point, about: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const [dx, dy] = [p.x - about.x, p.y - about.y];
  return { x: about.x + dx * cos - dy * sin, y: about.y + dx * sin + dy * cos };
}

/** How far above a shape its turning handle floats. */
const TURN_ARM = 34;

/**
 * The handles of a selected shape, where they are on the canvas. A line: its two ends, and its
 * middle (pull it to bend the line). A box shape: its four corners, and one above it to turn it by.
 */
export function handlesOf(s: Shape): ({ id: string } & Point)[] {
  if (s.kind === 'line') {
    return [
      { id: 'a', x: s.x, y: s.y },
      { id: 'b', x: s.x + s.w, y: s.y + s.h },
      { id: 'c', x: s.x + s.w / 2 + s.bx, y: s.y + s.h / 2 + s.by },
    ];
  }
  const c = centreOf(s);
  const at = (id: string, x: number, y: number) => ({ id, ...turned({ x, y }, c, s.rotate) });
  return [
    at('nw', s.x, s.y),
    at('ne', s.x + s.w, s.y),
    at('sw', s.x, s.y + s.h),
    at('se', s.x + s.w, s.y + s.h),
    at('turn', c.x, Math.min(s.y, s.y + s.h) - TURN_ARM),
  ];
}

/** Turning catches at every 15 degrees when it comes this close. */
const TURN_CATCH = 4;

/**
 * The shape with one handle pulled to a point.
 *   - a line's end moves there; its middle bends the line toward there;
 *   - a corner goes there while the opposite corner stays where it is on the canvas, even when
 *     the shape is turned (the box is worked out in the shape's own, un-turned, directions);
 *   - the turning handle turns the shape to face the point.
 */
export function resized(s: Shape, handle: string, p: Point, snap = false): Shape {
  if (handle === 'b') return { ...s, w: p.x - s.x, h: p.y - s.y };
  if (handle === 'a') return { ...s, x: p.x, y: p.y, w: s.x + s.w - p.x, h: s.y + s.h - p.y };
  if (handle === 'c') return { ...s, bx: p.x - (s.x + s.w / 2), by: p.y - (s.y + s.h / 2) };
  const c = centreOf(s);
  if (handle === 'turn') {
    // Straight up from the middle is no turn at all.
    let degrees = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI + 90;
    if (degrees > 180) degrees -= 360;
    const near = Math.round(degrees / 15) * 15;
    if (snap && Math.abs(degrees - near) <= TURN_CATCH) degrees = near;
    return { ...s, rotate: Math.round(degrees) === -180 ? 180 : Math.round(degrees) };
  }
  // The corner that stays: opposite the one held. Where it is on the canvas now:
  const stay = turned({ x: handle === 'nw' || handle === 'sw' ? s.x + s.w : s.x, y: handle === 'nw' || handle === 'ne' ? s.y + s.h : s.y }, c, s.rotate);
  // From it to the finger, seen in the shape's own directions, is the new box's width and height…
  const across = turned(p, stay, -s.rotate);
  const [w, h] = [across.x - stay.x, across.y - stay.y];
  // …and the new middle is half way between the two corners, on the canvas.
  const middle = { x: (stay.x + p.x) / 2, y: (stay.y + p.y) / 2 };
  return { ...s, x: middle.x - w / 2, y: middle.y - h / 2, w, h };
}

// ---------------------------------------------------------------- snapping

/** The grid everything catches on when nothing nearer does. */
export const GRID = 8;
/** How close a point must come to another shape's edge or middle to catch on it. */
const CATCH = 6;

/** The lines worth catching on: the canvas's edges and middle, and every other shape's edges and middle. */
export interface Lines {
  xs: number[];
  ys: number[];
}
export function linesOf(shapes: Shape[], except: string[]): Lines {
  const lines: Lines = { xs: [0, SIZE / 2, SIZE], ys: [0, SIZE / 2, SIZE] };
  for (const s of shapes) {
    // A turned shape's box is not where its edges are; only its middle is still true.
    if (except.includes(s.id)) continue;
    const c = centreOf(s);
    lines.xs.push(...(s.rotate ? [c.x] : [Math.min(s.x, s.x + s.w), c.x, Math.max(s.x, s.x + s.w)]));
    lines.ys.push(...(s.rotate ? [c.y] : [Math.min(s.y, s.y + s.h), c.y, Math.max(s.y, s.y + s.h)]));
  }
  return lines;
}

/** One number caught: on the nearest line if one is close (then `guide` says which), else on the grid. */
function caught(v: number, lines: number[]): { v: number; guide?: number } {
  let best: number | undefined;
  for (const line of lines) if (Math.abs(line - v) <= CATCH && (best === undefined || Math.abs(line - v) < Math.abs(best - v))) best = line;
  return best === undefined ? { v: Math.round(v / GRID) * GRID } : { v: best, guide: best };
}

/** A point caught on the lines or the grid. `gx` and `gy` are the guide lines to show, if any. */
export function snapPoint(p: Point, lines: Lines): Point & { gx?: number; gy?: number } {
  const [x, y] = [caught(p.x, lines.xs), caught(p.y, lines.ys)];
  return { x: x.v, y: y.v, gx: x.guide, gy: y.guide };
}

/**
 * How far a box being moved should really go: the move asked for, adjusted so that its left,
 * middle or right (and top, middle or bottom) lands on a line if one is close, else its left and
 * top land on the grid.
 */
export function snapMove(box: Box, dx: number, dy: number, lines: Lines): { dx: number; dy: number; gx?: number; gy?: number } {
  const along = (start: number, size: number, d: number, cands: number[]) => {
    let best: { d: number; guide: number } | undefined;
    for (const part of [0, size / 2, size]) {
      const hit = caught(start + part + d, cands);
      if (hit.guide !== undefined && (!best || Math.abs(hit.guide - (start + part + d)) < Math.abs(best.d - d))) best = { d: hit.guide - start - part, guide: hit.guide };
    }
    return best ?? { d: Math.round((start + d) / GRID) * GRID - start, guide: undefined };
  };
  const [x, y] = [along(box.x, box.w, dx, lines.xs), along(box.y, box.h, dy, lines.ys)];
  return { dx: x.d, dy: y.d, gx: x.guide, gy: y.guide };
}

/**
 * The box round several shapes together: their true edges, without the half of an outline that
 * hangs outside (a shape drawn on the grid must still be on the grid after it is moved).
 */
export function boxAround(shapes: Shape[]): Box {
  const all = shapes.map((s) => boundsOf({ ...s, strokeWidth: 0 }));
  const x = Math.min(...all.map((b) => b.x));
  const y = Math.min(...all.map((b) => b.y));
  return { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y };
}

/** Does a shape's box touch a box dragged across the canvas? */
export function touches(s: Shape, area: Box): boolean {
  const b = boundsOf(s);
  return b.x <= area.x + area.w && b.x + b.w >= area.x && b.y <= area.y + area.h && b.y + b.h >= area.y;
}
