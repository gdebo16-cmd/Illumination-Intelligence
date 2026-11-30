// features/aether/config.ts - what an Aether drawing IS. Read by the browser and the server.
//
// A drawing is data, never code: a list of shapes on a square canvas. SVG code is only ever
// written FROM it (toSvg), never read back into it. Three things here matter most:
//
//   cleanDrawing()  the ONE gate. Everything passes it before it is stored (the page's saves, and
//                   later a Flicker's changes and an opened .svg). What comes out is always well
//                   formed: known shape kinds, numbers on the canvas, colours that are colours.
//   shapeMarkup()   the ONE place that says how a shape is drawn: its SVG tag and attributes.
//                   The page (React), a shape being dragged (set by hand) and toSvg all use it.
//   toSvg()         the drawing written out as SVG code.

/** The canvas is a square this many units across. A unit is a pixel at the size it is saved at. */
export const SIZE = 512;

export const SHAPE_KINDS = [
  { id: 'rect', name: 'Rectangle' },
  { id: 'ellipse', name: 'Ellipse' },
  { id: 'line', name: 'Line' },
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number]['id'];

/** No colour: nothing is painted. */
export const NONE = 'none';

export interface Shape {
  id: string;
  kind: ShapeKind;
  /** A rectangle or ellipse fills the box from (x, y), w wide and h tall. A line runs from (x, y) to (x + w, y + h), so its w and h may be negative. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** "#rrggbb", or "none". A line has no fill. */
  fill: string;
  /** The outline: "#rrggbb", or "none". */
  stroke: string;
  /** How thick the outline is, in canvas units. */
  strokeWidth: number;
  /** A rectangle's rounded corners. */
  radius: number;
}

export interface DrawingData {
  version: 1;
  /** Shapes in the order they are painted: the last one is on top. */
  shapes: Shape[];
}

export const LIMITS = { name: 80, shapes: 300, strokeWidth: 64, radius: SIZE / 2 } as const;

/** The look a new shape gets until the person picks another. */
export interface Style {
  fill: string;
  stroke: string;
  strokeWidth: number;
}
export const FIRST_STYLE: Style = { fill: '#8f93ff', stroke: '#1b1d3a', strokeWidth: 6 };

// Not crypto.randomUUID(): a browser only has that on https or localhost, and the dev app is
// often opened from the iPad over plain http.
export const newId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export const emptyDrawing = (): DrawingData => ({ version: 1, shapes: [] });

const isKind = (v: unknown): v is ShapeKind => SHAPE_KINDS.some((k) => k.id === v);
const colour = (v: unknown, fallback: string) => (v === NONE ? NONE : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  // Two decimals are plenty on a 512 canvas, and keep the stored text and the SVG code short.
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
};

/** One shape made well formed, or null if it is not a shape at all. */
function cleanShape(input: unknown, taken: Set<string>): Shape | null {
  if (input === null || typeof input !== 'object') return null;
  const s = input as Record<string, unknown>;
  if (!isKind(s.kind)) return null;
  let id = typeof s.id === 'string' && /^[\w-]{1,24}$/.test(s.id) ? s.id : newId();
  while (taken.has(id)) id = newId();
  taken.add(id);
  const line = s.kind === 'line';
  // A shape may hang over the edge, but not sit wholly off in the distance.
  let x = num(s.x, -SIZE, SIZE * 2, 0);
  let y = num(s.y, -SIZE, SIZE * 2, 0);
  let w = num(s.w, -SIZE * 2, SIZE * 2, 0);
  let h = num(s.h, -SIZE * 2, SIZE * 2, 0);
  if (!line) {
    // A box is kept with its corner at the top left and a size above nothing.
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    w = Math.max(1, w);
    h = Math.max(1, h);
  }
  const stroke = colour(s.stroke, line ? FIRST_STYLE.stroke : NONE);
  return {
    id,
    kind: s.kind,
    x, y, w, h,
    fill: line ? NONE : colour(s.fill, FIRST_STYLE.fill),
    stroke,
    // A line with no outline, or none at all, could not be seen or picked up again.
    strokeWidth: num(s.strokeWidth, line ? 1 : 0, LIMITS.strokeWidth, line ? FIRST_STYLE.strokeWidth : 0),
    radius: s.kind === 'rect' ? num(s.radius, 0, LIMITS.radius, 0) : 0,
  };
}

/** The gate: whatever comes in, a well-formed drawing comes out. */
export function cleanDrawing(input: unknown): DrawingData {
  const raw = input !== null && typeof input === 'object' ? (input as { shapes?: unknown }).shapes : null;
  const taken = new Set<string>();
  const shapes = (Array.isArray(raw) ? raw : [])
    .slice(0, LIMITS.shapes)
    .map((s) => cleanShape(s, taken))
    .filter((s): s is Shape => s !== null)
    // A line must be seen: one given "none" as its colour gets the first colour back.
    .map((s) => (s.kind === 'line' && s.stroke === NONE ? { ...s, stroke: FIRST_STYLE.stroke } : s));
  return { version: 1, shapes };
}

/** A new shape of this kind at a point, with no size yet (it grows as the finger moves). */
export const newShape = (kind: ShapeKind, x: number, y: number, style: Style): Shape => ({
  id: newId(),
  kind,
  x, y, w: 0, h: 0,
  fill: kind === 'line' ? NONE : style.fill,
  stroke: kind === 'line' && style.stroke === NONE ? FIRST_STYLE.stroke : style.stroke,
  strokeWidth: kind === 'line' ? Math.max(1, style.strokeWidth) : style.strokeWidth,
  radius: 0,
});

/** How a shape is drawn: its SVG tag and attributes. The one place that decides it. */
export function shapeMarkup(s: Shape): { tag: 'rect' | 'ellipse' | 'line'; attrs: Record<string, string | number> } {
  const paint = { stroke: s.stroke, 'stroke-width': s.stroke === NONE ? 0 : s.strokeWidth };
  if (s.kind === 'line') return { tag: 'line', attrs: { x1: s.x, y1: s.y, x2: s.x + s.w, y2: s.y + s.h, ...paint, 'stroke-linecap': 'round' } };
  // While it is being drawn a box may run up or left of where the finger went down.
  const x = Math.min(s.x, s.x + s.w);
  const y = Math.min(s.y, s.y + s.h);
  const w = Math.abs(s.w);
  const h = Math.abs(s.h);
  if (s.kind === 'ellipse') return { tag: 'ellipse', attrs: { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, fill: s.fill, ...paint } };
  return { tag: 'rect', attrs: { x, y, width: w, height: h, ...(s.radius ? { rx: Math.min(s.radius, w / 2, h / 2) } : {}), fill: s.fill, ...paint } };
}

/** The box a shape takes up, for the dashed outline round the selected one. */
export function boundsOf(s: Shape): { x: number; y: number; w: number; h: number } {
  const pad = (s.stroke === NONE ? 0 : s.strokeWidth) / 2;
  const x = Math.min(s.x, s.x + s.w) - pad;
  const y = Math.min(s.y, s.y + s.h) - pad;
  return { x, y, w: Math.abs(s.w) + pad * 2, h: Math.abs(s.h) + pad * 2 };
}

/** The drawing as SVG code. Every value in it comes through cleanDrawing, so nothing needs escaping. */
export function toSvg(drawing: DrawingData): string {
  const lines = cleanDrawing(drawing).shapes.map((s) => {
    const { tag, attrs } = shapeMarkup(s);
    return `  <${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
  });
  return [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">`, ...lines, '</svg>', ''].join('\n');
}
