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
//
// The sums the page needs while a shape is dragged (handles, resizing, snapping) are in edit.ts.

/** The canvas is a square this many units across. A unit is a pixel at the size it is saved at. */
export const SIZE = 512;

export const SHAPE_KINDS = [
  { id: 'rect', name: 'Rectangle' },
  { id: 'ellipse', name: 'Ellipse' },
  { id: 'triangle', name: 'Triangle' },
  { id: 'diamond', name: 'Diamond' },
  { id: 'hexagon', name: 'Hexagon' },
  { id: 'star', name: 'Star' },
  { id: 'arrow', name: 'Arrow' },
  { id: 'line', name: 'Line' },
  { id: 'pen', name: 'Pen' },
  { id: 'text', name: 'Text' },
] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number]['id'];

/** A line or a pen stroke is "open": it has no inside to fill, and must have an outline to be seen. */
export const isOpen = (kind: ShapeKind) => kind === 'line' || kind === 'pen';

/** The typefaces text can be set in. Each is a list: the first one the device has is used. */
export const FONTS = [
  { id: 'sans', name: 'Plain', css: 'Segoe UI, Helvetica Neue, Helvetica, Arial, sans-serif' },
  { id: 'serif', name: 'Bookish', css: 'Georgia, Times New Roman, Times, serif' },
  { id: 'round', name: 'Friendly', css: 'Trebuchet MS, Verdana, Geneva, sans-serif' },
  { id: 'mono', name: 'Typewriter', css: 'Consolas, Menlo, Courier New, monospace' },
] as const;
export type FontId = (typeof FONTS)[number]['id'];
export const fontCss = (id: FontId) => (FONTS.find((f) => f.id === id) ?? FONTS[0]).css;

// A five-pointed star, stretched so its points touch all four sides of its box.
const STAR = (() => {
  const raw = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.2 : 0.5;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    return [r * Math.cos(a), r * Math.sin(a)];
  });
  const xs = raw.map((p) => p[0]);
  const ys = raw.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return raw.map(([x, y]) => [(x - x0) / (x1 - x0), (y - y0) / (y1 - y0)]);
})();

/**
 * The shapes with straight sides: their corners inside a box 1 wide and 1 tall. A shape of one of
 * these kinds is its box (x, y, w, h) like a rectangle, so it moves and resizes the same way.
 */
export const POLYGONS: Partial<Record<ShapeKind, number[][]>> = {
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
  star: STAR,
  arrow: [[0, 0.3], [0.6, 0.3], [0.6, 0], [1, 0.5], [0.6, 1], [0.6, 0.7], [0, 0.7]],
};

/** No colour: nothing is painted. */
export const NONE = 'none';

export interface Shape {
  id: string;
  kind: ShapeKind;
  /** A box shape fills the box from (x, y), w wide and h tall. A line runs from (x, y) to (x + w, y + h), so its w and h may be negative. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** "#rrggbb", or "none". A line or pen stroke has no fill. For text, the colour of the letters. */
  fill: string;
  /** The outline: "#rrggbb", or "none". */
  stroke: string;
  /** How thick the outline is, in canvas units. */
  strokeWidth: number;
  /** A rectangle's rounded corners. */
  radius: number;
  /**
   * A pen stroke's points: x, y, x, y… each a fraction (0 to 1) of the way across and down its
   * box. Kept as fractions so the stroke moves and resizes with its box. Empty for other kinds.
   */
  points: number[];
  /** How blurred the whole shape is: 0 (sharp) to LIMITS.blur, in canvas units. */
  blur: number;
  /** Softness: a glow of the shape's own colours around it, 0 (none) to LIMITS.blur. The shape itself stays crisp. */
  soft: number;
  /** How solid it is: 1 is solid, lower lets what is behind show through. */
  opacity: number;
  /** Turned about its middle, in degrees, clockwise (-180 to 180). A line is never turned: its ends say where it goes. */
  rotate: number;
  /** A second colour its main colour blends into ("#rrggbb"), or "" for one plain colour. The main colour is the fill, or for a line or pen stroke the stroke. */
  blend: string;
  /** Which way the blend runs, in degrees: 0 is left to right, 90 top to bottom. A line blends from its start to its end. */
  blendAngle: number;
  /** A line's bend: how far the middle of the line is pulled from the straight path. (0, 0) is straight. */
  bx: number;
  by: number;
  /** The group it belongs to, or "". Shapes of one group are picked, moved and deleted together. */
  group: string;
  /** For text: the words. Its box says how big: h is the letter size, and the words are fitted to w. */
  text: string;
  font: FontId;
  bold: boolean;
}

export interface DrawingData {
  version: 1;
  /** Shapes in the order they are painted: the last one is on top. */
  shapes: Shape[];
}

export const LIMITS = { name: 80, shapes: 300, strokeWidth: 64, radius: SIZE / 2, penPoints: 200, blur: 40, text: 120 } as const;

/** The look a new shape gets until the person picks another. */
export interface Style {
  fill: string;
  stroke: string;
  strokeWidth: number;
}
export const FIRST_STYLE: Style = { fill: '#8fe3c4', stroke: '#16343a', strokeWidth: 6 };

// Not crypto.randomUUID(): a browser only has that on https or localhost, and the dev app is
// often opened from the iPad over plain http.
export const newId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export const emptyDrawing = (): DrawingData => ({ version: 1, shapes: [] });

const isKind = (v: unknown): v is ShapeKind => SHAPE_KINDS.some((k) => k.id === v);
const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const colour = (v: unknown, fallback: string) => (v === NONE ? NONE : isColour(v) ? v.toLowerCase() : fallback);
const name = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,24}$/.test(v) ? v : '');
const num = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  // Two decimals are plenty on a 512 canvas, and keep the stored text and the SVG code short.
  return Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
};
/** Words for a text shape: one line, nothing unseen in it, never empty. */
const words = (v: unknown) =>
  (typeof v === 'string' ? v : '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.text) || 'Text';

/** One shape made well formed, or null if it is not a shape at all. */
function cleanShape(input: unknown, taken: Set<string>): Shape | null {
  if (input === null || typeof input !== 'object') return null;
  const s = input as Record<string, unknown>;
  if (!isKind(s.kind)) return null;
  let id = name(s.id) || newId();
  while (taken.has(id)) id = newId();
  taken.add(id);
  const line = s.kind === 'line';
  const open = isOpen(s.kind);
  const text = s.kind === 'text';
  // A pen stroke is its points: without at least two, there is nothing to draw.
  const points = s.kind === 'pen' && Array.isArray(s.points) ? s.points.slice(0, LIMITS.penPoints * 2).map((p) => num(p, 0, 1, 0)) : [];
  if (points.length % 2) points.pop();
  if (s.kind === 'pen' && points.length < 4) return null;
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
  let fill = open ? NONE : colour(s.fill, FIRST_STYLE.fill);
  const stroke = colour(s.stroke, open ? FIRST_STYLE.stroke : NONE);
  // Letters with no colour and no outline could not be seen or picked up again.
  if (text && fill === NONE && stroke === NONE) fill = FIRST_STYLE.stroke;
  return {
    id,
    kind: s.kind,
    x, y, w, h,
    fill,
    stroke,
    // A line with no outline, or none at all, could not be seen or picked up again.
    strokeWidth: num(s.strokeWidth, open ? 1 : 0, LIMITS.strokeWidth, open ? FIRST_STYLE.strokeWidth : 0),
    radius: s.kind === 'rect' ? num(s.radius, 0, LIMITS.radius, 0) : 0,
    points,
    // Whole numbers: they become part of a filter's name (filterId).
    blur: Math.round(num(s.blur, 0, LIMITS.blur, 0)),
    soft: Math.round(num(s.soft, 0, LIMITS.blur, 0)),
    // Never wholly see-through: it could not be seen or picked up again.
    opacity: num(s.opacity, 0.05, 1, 1),
    rotate: line ? 0 : num(s.rotate, -180, 180, 0),
    blend: isColour(s.blend) ? s.blend.toLowerCase() : '',
    blendAngle: Math.round(num(s.blendAngle, 0, 359, 0)),
    bx: line ? num(s.bx, -SIZE * 2, SIZE * 2, 0) : 0,
    by: line ? num(s.by, -SIZE * 2, SIZE * 2, 0) : 0,
    group: name(s.group),
    text: text ? words(s.text) : '',
    font: FONTS.some((f) => f.id === s.font) ? (s.font as FontId) : 'sans',
    bold: s.bold === true,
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
    .map((s) => (isOpen(s.kind) && s.stroke === NONE ? { ...s, stroke: FIRST_STYLE.stroke } : s));
  // A group of one is no group.
  const sizes = new Map<string, number>();
  for (const s of shapes) if (s.group) sizes.set(s.group, (sizes.get(s.group) ?? 0) + 1);
  return { version: 1, shapes: shapes.map((s) => (s.group && sizes.get(s.group) === 1 ? { ...s, group: '' } : s)) };
}

/** A new shape of this kind at a point, with no size yet (it grows as the finger moves). */
export const newShape = (kind: ShapeKind, x: number, y: number, style: Style): Shape => ({
  id: newId(),
  kind,
  x, y, w: 0, h: 0,
  fill: isOpen(kind) ? NONE : style.fill,
  stroke: isOpen(kind) && style.stroke === NONE ? FIRST_STYLE.stroke : style.stroke,
  strokeWidth: isOpen(kind) ? Math.max(1, style.strokeWidth) : style.strokeWidth,
  radius: 0,
  points: [],
  blur: 0,
  soft: 0,
  opacity: 1,
  rotate: 0,
  blend: '',
  blendAngle: 0,
  bx: 0,
  by: 0,
  group: '',
  text: kind === 'text' ? 'Text' : '',
  font: 'sans',
  bold: false,
});

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The name of the filter a shape with this blur and softness uses. Shapes with the same two share one. */
export const filterId = (s: Pick<Shape, 'blur' | 'soft'>) => `ae-${s.blur}-${s.soft}`;

/** The middle of a shape: what it turns about. */
export const centreOf = (s: Shape) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 });

/** A shape's turn as an SVG transform, or "" when it is not turned. Its outline wears the same one. */
export const turnOf = (s: Shape) => {
  const c = centreOf(s);
  return s.rotate && s.kind !== 'line' ? `rotate(${s.rotate} ${r2(c.x)} ${r2(c.y)})` : '';
};

/**
 * A shape's blend, if it has one: where it runs from and to (in canvas units, so it works for a
 * level line too, which has no height to take a share of) and its two colours.
 */
export function gradientOf(s: Shape): { id: string; attrs: Record<string, number>; from: string; to: string } | null {
  const from = isOpen(s.kind) ? s.stroke : s.fill;
  if (!s.blend || from === NONE) return null;
  const id = `ag-${s.id}`;
  if (s.kind === 'line') return { id, attrs: { x1: r2(s.x), y1: r2(s.y), x2: r2(s.x + s.w), y2: r2(s.y + s.h) }, from, to: s.blend };
  const c = centreOf(s);
  // A turned shape carries its blend round with it, so the turn is taken off first: the
  // direction asked for is the direction seen on the canvas.
  const a = ((s.blendAngle - s.rotate) * Math.PI) / 180;
  const [dx, dy] = [Math.cos(a), Math.sin(a)];
  // Far enough each way to reach the box's edge in that direction.
  const reach = Math.abs((s.w / 2) * dx) + Math.abs((s.h / 2) * dy);
  return { id, attrs: { x1: r2(c.x - dx * reach), y1: r2(c.y - dy * reach), x2: r2(c.x + dx * reach), y2: r2(c.y + dy * reach) }, from, to: s.blend };
}

/**
 * What a drawing keeps in its <defs>, as SVG code: one filter per pair of blur and softness in
 * use, and one gradient per blended shape. Only numbers and colours from the gate go into it. A
 * filter's room is given in canvas units, not as a share of the shape: a level line has no height,
 * and a share of nothing is nothing.
 */
export function defsOf(shapes: Shape[]): string {
  const seen = new Map<string, Pick<Shape, 'blur' | 'soft'>>();
  for (const s of shapes) if (s.blur || s.soft) seen.set(filterId(s), { blur: Math.round(s.blur), soft: Math.round(s.soft) });
  const filters = [...seen].map(([id, { blur, soft }]) => {
    const room = `filterUnits="userSpaceOnUse" x="${-SIZE}" y="${-SIZE}" width="${SIZE * 3}" height="${SIZE * 3}"`;
    // Softness: a blurred copy underneath, the shape itself (blurred or not) on top.
    const steps = [
      blur ? `<feGaussianBlur in="SourceGraphic" stdDeviation="${blur}" result="body"/>` : '',
      soft ? `<feGaussianBlur in="${blur ? 'body' : 'SourceGraphic'}" stdDeviation="${soft}" result="glow"/><feMerge><feMergeNode in="glow"/><feMergeNode in="${blur ? 'body' : 'SourceGraphic'}"/></feMerge>` : '',
    ].join('');
    return `<filter id="${id}" ${room}>${steps}</filter>`;
  });
  const gradients = shapes.map(gradientOf).filter((g) => g !== null).map((g) =>
    `<linearGradient id="${g.id}" gradientUnits="userSpaceOnUse" ${Object.entries(g.attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}><stop offset="0" stop-color="${g.from}"/><stop offset="1" stop-color="${g.to}"/></linearGradient>`,
  );
  return [...filters, ...gradients].join('');
}

/**
 * A smooth path through points (x, y, x, y…): each point pulls the curve toward it, and the curve
 * passes through the middle of each pair. That rounds off the small jitters of a hand.
 */
export function pathThrough(p: number[]): string {
  const n = p.length / 2;
  if (n < 2) return '';
  let d = `M${r2(p[0])} ${r2(p[1])}`;
  for (let i = 1; i < n - 1; i++) d += ` Q${r2(p[i * 2])} ${r2(p[i * 2 + 1])} ${r2((p[i * 2] + p[i * 2 + 2]) / 2)} ${r2((p[i * 2 + 1] + p[i * 2 + 3]) / 2)}`;
  return `${d} L${r2(p[n * 2 - 2])} ${r2(p[n * 2 - 1])}`;
}

/**
 * A pen stroke from the points a finger went through (in canvas units), or null if it hardly
 * moved. Points too close together are dropped, a very long stroke is thinned to the limit, and
 * what is left is kept as fractions of the stroke's box.
 */
export function penFrom(drawn: number[], style: Style): Shape | null {
  let pts: number[] = [];
  for (let i = 0; i < drawn.length - 1; i += 2) {
    const last = pts.length - 2;
    if (last < 0 || Math.hypot(drawn[i] - pts[last], drawn[i + 1] - pts[last + 1]) >= 3) pts.push(drawn[i], drawn[i + 1]);
  }
  while (pts.length / 2 > LIMITS.penPoints) pts = pts.filter((_, i) => Math.floor(i / 2) % 2 === 0 || i >= pts.length - 2);
  if (pts.length < 4) return null;
  const xs = pts.filter((_, i) => i % 2 === 0);
  const ys = pts.filter((_, i) => i % 2 === 1);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(1, Math.max(...xs) - x);
  const h = Math.max(1, Math.max(...ys) - y);
  return { ...newShape('pen', r2(x), r2(y), style), w: r2(w), h: r2(h), points: pts.map((v, i) => Math.round(((v - (i % 2 ? y : x)) / (i % 2 ? h : w)) * 1000) / 1000) };
}

/** The point a bent line's curve is pulled toward (twice the pull from the middle: the curve passes through the pull itself). */
const lineControl = (s: Shape) => ({ x: s.x + s.w / 2 + s.bx * 2, y: s.y + s.h / 2 + s.by * 2 });

/**
 * How a shape is drawn: its SVG tag and attributes (and for text, its words). The one place that
 * decides it.
 */
export function shapeMarkup(s: Shape): { tag: 'rect' | 'ellipse' | 'polygon' | 'path' | 'text'; attrs: Record<string, string | number>; text?: string } {
  const blend = gradientOf(s);
  const main = blend ? `url(#${blend.id})` : undefined;
  const turn = turnOf(s);
  const paint = {
    stroke: (isOpen(s.kind) && main) || s.stroke,
    'stroke-width': s.stroke === NONE ? 0 : s.strokeWidth,
    ...(s.opacity < 1 ? { opacity: s.opacity } : {}),
    ...(s.blur || s.soft ? { filter: `url(#${filterId(s)})` } : {}),
    ...(turn ? { transform: turn } : {}),
  };
  const fill = main ?? s.fill;
  if (s.kind === 'line') {
    const c = lineControl(s);
    const to = `${r2(s.x + s.w)} ${r2(s.y + s.h)}`;
    return { tag: 'path', attrs: { d: `M${r2(s.x)} ${r2(s.y)} ${s.bx || s.by ? `Q${r2(c.x)} ${r2(c.y)} ${to}` : `L${to}`}`, fill: NONE, ...paint, 'stroke-linecap': 'round' } };
  }
  // While it is being drawn a box may run up or left of where the finger went down.
  const x = Math.min(s.x, s.x + s.w);
  const y = Math.min(s.y, s.y + s.h);
  const w = Math.abs(s.w);
  const h = Math.abs(s.h);
  if (s.kind === 'pen') return { tag: 'path', attrs: { d: pathThrough(s.points.map((v, i) => (i % 2 ? y + v * h : x + v * w))), fill: NONE, ...paint, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } };
  if (s.kind === 'text') {
    // The letters are h tall and stand on a line four fifths of the way down the box; the words are fitted to its width.
    return { tag: 'text', text: s.text, attrs: { x: r2(x), y: r2(y + h * 0.8), 'font-size': r2(h), 'font-family': fontCss(s.font), 'font-weight': s.bold ? 700 : 400, textLength: r2(w), lengthAdjust: 'spacingAndGlyphs', fill, ...paint, 'stroke-linejoin': 'round' } };
  }
  const corners = POLYGONS[s.kind];
  if (corners) return { tag: 'polygon', attrs: { points: corners.map(([u, v]) => `${r2(x + u * w)},${r2(y + v * h)}`).join(' '), fill, ...paint, 'stroke-linejoin': 'round' } };
  if (s.kind === 'ellipse') return { tag: 'ellipse', attrs: { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2, fill, ...paint } };
  return { tag: 'rect', attrs: { x, y, width: w, height: h, ...(s.radius ? { rx: Math.min(s.radius, w / 2, h / 2) } : {}), fill, ...paint } };
}

/** A shape's attributes without its paint: where it is, for the unseen band under a thin stroke. */
export const geometryOf = (attrs: Record<string, string | number>) => Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== 'fill' && k !== 'opacity' && k !== 'filter' && !k.startsWith('stroke')));

/** The box a shape takes up before it is turned, for the dashed outline round the selected one. */
export function boundsOf(s: Shape): { x: number; y: number; w: number; h: number } {
  const pad = (s.stroke === NONE ? 0 : s.strokeWidth) / 2;
  // A bent line reaches out to where its middle was pulled.
  const xs = [s.x, s.x + s.w, ...(s.kind === 'line' ? [s.x + s.w / 2 + s.bx] : [])];
  const ys = [s.y, s.y + s.h, ...(s.kind === 'line' ? [s.y + s.h / 2 + s.by] : [])];
  const x = Math.min(...xs) - pad;
  const y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The drawing as SVG code. Every attribute's value comes through cleanDrawing (numbers, colours
 * and names from fixed lists), so only a text shape's words need escaping.
 */
export function toSvg(drawing: DrawingData): string {
  const { shapes } = cleanDrawing(drawing);
  const lines = shapes.map((s) => {
    const { tag, attrs, text } = shapeMarkup(s);
    const open = `  <${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}`;
    return text === undefined ? `${open}/>` : `${open}>${escape(text)}</${tag}>`;
  });
  const defs = defsOf(shapes);
  return [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">`, ...(defs ? [`  <defs>${defs}</defs>`] : []), ...lines, '</svg>', ''].join('\n');
}
