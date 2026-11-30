'use client';

// features/aether/components/Aether.tsx - the vector and icon maker's page.
//
// The drawing is data (features/aether/config.ts): a list of shapes. This page changes that list
// and saves it 0.7 seconds after a change; there is no Save button. The SVG code beside the canvas
// is written from the list each time it changes. It is never read back in.
//
// The rule for anything dragged here, the same as in Eos: WHILE A FINGER IS DOWN, REACT DRAWS
// NOTHING. Between down() and up() no state is set. A shape being drawn, the box dragged to select
// several, and the snapping guides are SVG elements made by hand in the "draft" layer; a shape
// being moved gets a `transform` set by hand; one being resized, bent or turned has its attributes
// set by hand (drawByHand, with the same shapeMarkup React uses). All are updated at most once per
// screen refresh (requestAnimationFrame). The list of shapes changes once, in up().
//
// The sums for handles, resizing and snapping are in features/aether/edit.ts.

import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import AppShell from '@/core/shell/AppShell';
import useSidebar from '@/core/shell/hooks/use-sidebar';
import {
  boundsOf, cleanDrawing, defsOf, FIRST_STYLE, fontCss, FONTS, geometryOf, gradientOf, isOpen, LIMITS, newId, newShape, NONE, pathThrough, penFrom,
  POLYGONS, shapeMarkup, SHAPE_KINDS, SIZE, toSvg, turnOf, type DrawingData, type FontId, type Shape, type ShapeKind, type Style,
} from '../config';
import { boxAround, handlesOf, linesOf, resized, snapMove, snapPoint, touches, type Box, type Lines, type Point } from '../edit';

interface Summary {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}
interface Open {
  id: string;
  name: string;
  data: DrawingData;
}
type Tool = 'select' | ShapeKind;
/** What the finger is holding, from down() to up(). Kept in a ref: changing it draws nothing. */
type Held = { pointerId: number; start: Point; now: Point; lines: Lines | null } & (
  | { kind: 'draw'; shape: Shape; el: SVGElement }
  // The pen: every point the finger went through, in canvas units (x, y, x, y…).
  | { kind: 'pen'; pts: number[]; el: SVGElement }
  // Text is placed with a tap: nothing shows until the finger lifts.
  | { kind: 'place' }
  // Moving: the shapes held, everything drawn for them with the transform each had, and the box round them all.
  | { kind: 'move'; ids: string[]; els: { el: Element; was: string | null }[]; box: Box; dx: number; dy: number }
  | { kind: 'resize'; handle: string; from: Shape; shape: Shape; els: Element[] }
  // A box dragged over empty canvas, to select what it touches. A tap there selects nothing.
  | { kind: 'area'; el: SVGElement }
);

const SVG_NS = 'http://www.w3.org/2000/svg';
/** A line is thin: an unseen band this wide lies under it so a finger can pick it up. */
const LINE_GRAB = 28;
/** A press that moved less than this is a tap, not a shape. */
const SMALLEST = 4;
/** How many steps back Undo can go. */
const MOST_UNDO = 100;
/** Changes of one sort this close together (dragging a colour or a slider) are one step to undo. */
const SAME_STEP_MS = 800;
/** How tall new text is. */
const TEXT_SIZE = 56;

const setAttrs = (el: Element, attrs: Record<string, string | number>) => {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
};
/** shapeMarkup's attributes under the names React wants ("stroke-width" is strokeWidth). */
const reactAttrs = (attrs: Record<string, string | number>) => Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), v]));

/** The dashed outline of a shape: its box, a little outside it, turned as the shape is. */
const outlineAttrs = (s: Shape) => {
  const b = boundsOf(s);
  return { x: b.x - 3, y: b.y - 3, width: b.w + 6, height: b.h + 6 };
};

/** Everything drawn for one shape, set by hand to match it: itself, its grab band, its outline, its blend. */
function drawByHand(svg: SVGSVGElement, s: Shape) {
  const { attrs } = shapeMarkup(s);
  const turn = turnOf(s);
  const put = (el: Element | null, values: Record<string, string | number>) => {
    if (!el) return;
    setAttrs(el, values);
    // An attribute left out of `values` is not taken away by setting the others.
    if (!turn) el.removeAttribute('transform');
  };
  put(svg.querySelector(`[data-shape="${s.id}"]:not([data-grab])`), attrs);
  put(svg.querySelector(`[data-grab="${s.id}"]`), geometryOf(attrs));
  put(svg.querySelector(`[data-outline="${s.id}"]`), { ...outlineAttrs(s), ...(turn ? { transform: turn } : {}) });
  const blend = gradientOf(s);
  const gradient = blend && svg.querySelector(`[id="${blend.id}"]`);
  if (blend && gradient) setAttrs(gradient, blend.attrs);
}

/** How wide words are at a size, measured by the browser. A text shape's box is made this wide, so the letters keep their natural shape. */
let ruler: CanvasRenderingContext2D | null = null;
function widthOf(text: string, font: FontId, bold: boolean, size: number): number {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return text.length * size * 0.55;
  ruler.font = `${bold ? 700 : 400} ${size}px ${fontCss(font)}`;
  return Math.max(4, Math.round(ruler.measureText(text).width));
}

const HINTS: Partial<Record<Tool, string>> = {
  select: 'Tap a shape to pick it; drag it to move it, or pull a dot to resize, bend or turn it. Drag across empty canvas to pick several',
  pen: 'Draw freehand on the canvas; your line is smoothed when you lift',
  line: 'Drag to draw a line. Then, with Select, pull its middle dot to bend it into a curve',
  text: 'Tap the canvas where the words should go, then type them on the right',
};
const TOOLS: { id: Tool; name: string; hint: string }[] = [
  { id: 'select', name: 'Select', hint: HINTS.select! },
  ...SHAPE_KINDS.map((k) => ({ id: k.id as Tool, name: k.name, hint: HINTS[k.id] ?? `Drag on the canvas to draw ${/^[aeiou]/.test(k.id) ? 'an' : 'a'} ${k.name.toLowerCase()}` })),
];

/** The little picture on a tool. The straight-sided shapes are drawn from the same corners the canvas uses. */
function ToolIcon({ id }: { id: Tool }) {
  const corners = id === 'select' ? undefined : POLYGONS[id];
  const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg className="aether-glyph" viewBox="0 0 20 20" aria-hidden="true">
      {corners && <polygon points={corners.map(([u, v]) => `${2 + u * 16},${2 + v * 16}`).join(' ')} {...line} />}
      {id === 'rect' && <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" {...line} />}
      {id === 'ellipse' && <ellipse cx="10" cy="10" rx="7.5" ry="6.5" {...line} />}
      {id === 'line' && <path d="M3 16Q6 4 17 4" {...line} />}
      {id === 'pen' && <path d="M2.5 14c3-8 5 4 7.5-2s4-7 7.5-3" {...line} />}
      {id === 'text' && <path d="M4 5V3.5h12V5M10 3.5v13M7.5 16.5h5" {...line} />}
      {id === 'select' && <path d="M5 2.5v13.5l3.6-3.4 2.4 5 2.2-1-2.4-5H16z" fill="currentColor" />}
    </svg>
  );
}

/** A colour, with a "None" tick where having none makes sense. `none` is what stands for none ("none", or "" for a blend). */
function Colour({ label, value, fallback, none, onChange }: { label: string; value: string; fallback: string; none?: string; onChange: (v: string) => void }) {
  const off = none !== undefined && value === none;
  return (
    <div className="aether-field">
      <span>{label}</span>
      <span className="aether-colour">
        <input type="color" aria-label={label} value={off ? fallback : value} disabled={off} onChange={(e) => onChange(e.target.value)} />
        {none !== undefined && (
          <label>
            <input type="checkbox" checked={off} onChange={(e) => onChange(e.target.checked ? none : fallback)} /> None
          </label>
        )}
      </span>
    </div>
  );
}

/** A dial: a slider with its name and its value. */
function Dial({ label, value, min, max, step = 1, unit = '', hint, disabled, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; hint?: string; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <label className="aether-field">
      <span>{label} <output>{value}{unit}</output></span>
      <input type="range" min={min} max={max} step={step} value={value} title={hint} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

type Look = Partial<Pick<Shape, 'fill' | 'stroke' | 'strokeWidth' | 'radius' | 'blur' | 'soft' | 'opacity' | 'rotate' | 'blend' | 'blendAngle'>>;

export default function Aether() {
  const panel = useSidebar();
  const [drawings, setDrawings] = useState<Summary[]>([]);
  const [drawing, setDrawing] = useState<Open | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [tool, setTool] = useState<Tool>('rect');
  /** The ids of the shapes that are selected. One: it shows its handles. Several: they move and change together. */
  const [selected, setSelected] = useState<string[]>([]);
  /** The look the next shape gets. */
  const [style, setStyle] = useState<Style>(FIRST_STYLE);
  const [snap, setSnap] = useState(true);
  const [copied, setCopied] = useState('');
  /** A text shape just placed: its words box takes the keyboard. */
  const [typing, setTyping] = useState('');

  const canvas = useRef<SVGSVGElement>(null);
  const draft = useRef<SVGGElement>(null);
  const held = useRef<Held | null>(null);
  const frame = useRef(0);
  const wordsBox = useRef<HTMLInputElement>(null);

  // What the handlers below need the newest of, without being made again on every change.
  const now = useRef({ drawing, tool, style, selected, snap });
  useEffect(() => {
    now.current = { drawing, tool, style, selected, snap };
  }, [drawing, tool, style, selected, snap]);

  // ---------------------------------------------------------------- saving
  // `unsaved` is true from a change until that change has been sent.
  const unsaved = useRef(false);

  const store = useCallback(async (d: Open, leaving = false) => {
    try {
      // keepalive lets the request finish even as the page is being closed.
      const res = await fetch(`/api/aether/drawings/${d.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: d.name, data: d.data }), keepalive: leaving });
      if (!res.ok) throw new Error('not saved');
      const saved = (await res.json()) as Summary;
      setDrawings((all) => [saved, ...all.filter((x) => x.id !== saved.id)]);
      if (!unsaved.current) setSaveState('saved');
    } catch {
      unsaved.current = true; // so the next change, or leaving the page, tries again
      setSaveState('failed');
    }
  }, []);

  // Undo and redo: the drawings as they were before each change, and the ones undone. Kept in
  // refs; `steps` is only there so the two buttons know when to switch on and off.
  const past = useRef<DrawingData[]>([]);
  const future = useRef<DrawingData[]>([]);
  const lastStep = useRef({ sort: '', at: 0 });
  const [steps, setSteps] = useState({ back: 0, forward: 0 });
  const countSteps = () => setSteps({ back: past.current.length, forward: future.current.length });

  /** Show and save a drawing as it now is. */
  const put = useCallback((next: Open) => {
    now.current = { ...now.current, drawing: next }; // so a second change straight after starts from this one
    unsaved.current = true;
    setSaveState('saving');
    setDrawing(next);
  }, []);

  /**
   * Every change to the drawing goes through here, and through the gate (cleanDrawing). `sort`
   * names a change that comes in a stream (a colour being dragged): the stream is one step to undo.
   */
  const change = useCallback(
    (fn: (d: Open) => Open, sort = '') => {
      const d = now.current.drawing;
      if (!d) return;
      let next = fn(d);
      if (next.data !== d.data) {
        next = { ...next, data: cleanDrawing(next.data) };
        const sameStep = sort !== '' && sort === lastStep.current.sort && Date.now() - lastStep.current.at < SAME_STEP_MS;
        if (!sameStep) past.current = [...past.current.slice(-(MOST_UNDO - 1)), d.data];
        future.current = [];
        lastStep.current = { sort, at: Date.now() };
        countSteps();
      }
      put(next);
    },
    [put],
  );
  /** Change the list of shapes. */
  const reshape = useCallback((fn: (shapes: Shape[]) => Shape[], sort = '') => change((d) => ({ ...d, data: { ...d.data, shapes: fn(d.data.shapes) } }), sort), [change]);

  /** Step back (undo) or forward again (redo): put that drawing back, and keep this one for the way back. */
  const step = useCallback(
    (back: boolean) => {
      const d = now.current.drawing;
      const from = back ? past : future;
      const to = back ? future : past;
      if (!d || !from.current.length || held.current) return;
      const data = from.current[from.current.length - 1];
      from.current = from.current.slice(0, -1);
      to.current = [...to.current, d.data];
      lastStep.current = { sort: '', at: 0 };
      countSteps();
      setSelected((ids) => ids.filter((id) => data.shapes.some((s) => s.id === id)));
      put({ ...d, data });
    },
    [put],
  );

  // A change is saved 0.7 seconds after the last one, so typing a name is one save, not ten.
  useEffect(() => {
    if (!drawing || !unsaved.current) return;
    const timer = setTimeout(() => {
      unsaved.current = false;
      void store(drawing);
    }, 700);
    return () => clearTimeout(timer);
  }, [drawing, store]);

  // Leaving the page (or switching apps on the iPad) before those 0.7 seconds are up: save now.
  useEffect(() => {
    const flush = () => {
      const d = now.current.drawing;
      if (!unsaved.current || !d) return;
      unsaved.current = false;
      void store(d, true);
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, [store]);

  // ---------------------------------------------------------------- opening, starting, deleting
  const open = useCallback(
    async (id: string) => {
      // The drawing being left may have a change still waiting to be saved.
      const leaving = now.current.drawing;
      if (unsaved.current && leaving) {
        unsaved.current = false;
        await store(leaving);
      }
      const res = await fetch(`/api/aether/drawings/${id}`);
      if (!res.ok) throw new Error('That drawing could not be opened.');
      const full = (await res.json()) as Open;
      // Undo belongs to the drawing that was open: a new one starts with nothing to undo.
      past.current = [];
      future.current = [];
      setSteps({ back: 0, forward: 0 });
      setDrawing({ id: full.id, name: full.name, data: full.data });
      setSelected([]);
      setSaveState('saved');
      window.history.replaceState(null, '', `/aether?asset=${full.id}`);
    },
    [store],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/aether/drawings');
        if (!res.ok) throw new Error('Your drawings could not be loaded.');
        const all = (await res.json()) as Summary[];
        if (cancelled) return;
        setDrawings(all);
        // Opened on a chosen drawing (/aether?asset=<id>, from the Library): show that one. Otherwise the one changed last.
        const asked = new URLSearchParams(window.location.search).get('asset');
        const first = all.find((d) => d.id === asked) ?? all[0];
        if (first) await open(first.id);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const startDrawing = async () => {
    setError(null);
    try {
      const res = await fetch('/api/aether/drawings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error('A new drawing could not be started.');
      const made = (await res.json()) as Open & Summary;
      setDrawings((all) => [{ id: made.id, name: made.name, createdAt: made.createdAt, updatedAt: made.updatedAt }, ...all]);
      await open(made.id);
      setTool('rect');
      panel.closeOnPhone();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const removeDrawing = async (d: Summary) => {
    if (!window.confirm(`Delete “${d.name}”? It can’t be brought back.`)) return;
    const res = await fetch(`/api/aether/drawings/${d.id}`, { method: 'DELETE' });
    if (!res.ok) return setError('That drawing could not be deleted.');
    const rest = drawings.filter((x) => x.id !== d.id);
    setDrawings(rest);
    if (drawing?.id !== d.id) return;
    unsaved.current = false; // nothing left to save
    setDrawing(null);
    setSelected([]);
    if (rest[0]) void open(rest[0].id).catch((err) => setError((err as Error).message));
    else window.history.replaceState(null, '', '/aether');
  };

  // ---------------------------------------------------------------- drawing and moving, by hand
  /** Where a pointer is, in the canvas's own units (0 to SIZE), whatever size the canvas is shown at. */
  const pointOf = (e: { clientX: number; clientY: number }, exact = false): Point => {
    const box = canvas.current!.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * SIZE;
    const y = ((e.clientY - box.top) / box.height) * SIZE;
    // Shapes sit on whole units, which keeps the SVG code tidy; a pen stroke keeps its fine wobble.
    return exact ? { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 } : { x: Math.round(x), y: Math.round(y) };
  };

  /** The two guide lines shown when something lines up with something else. Made by hand, once, in the draft layer. */
  const guides = useRef<{ x: SVGElement; y: SVGElement } | null>(null);
  const showGuides = (gx?: number, gy?: number) => {
    if (!guides.current) {
      const make = () => {
        const el = document.createElementNS(SVG_NS, 'line');
        el.setAttribute('class', 'aether-guide');
        draft.current!.appendChild(el);
        return el;
      };
      guides.current = { x: make(), y: make() };
    }
    const { x, y } = guides.current;
    if (gx === undefined) x.setAttribute('visibility', 'hidden');
    else setAttrs(x, { x1: gx, x2: gx, y1: 0, y2: SIZE, visibility: 'visible' });
    if (gy === undefined) y.setAttribute('visibility', 'hidden');
    else setAttrs(y, { y1: gy, y2: gy, x1: 0, x2: SIZE, visibility: 'visible' });
  };

  /** Put what is held where the finger now is. Sets attributes by hand; React is not involved. */
  const paint = () => {
    frame.current = 0;
    const h = held.current;
    if (!h || h.kind === 'place') return;
    if (h.kind === 'pen') return h.el.setAttribute('d', pathThrough(h.pts));
    if (h.kind === 'area') {
      return setAttrs(h.el, { x: Math.min(h.start.x, h.now.x), y: Math.min(h.start.y, h.now.y), width: Math.abs(h.now.x - h.start.x), height: Math.abs(h.now.y - h.start.y) });
    }
    if (h.kind === 'move') {
      const asked = { dx: h.now.x - h.start.x, dy: h.now.y - h.start.y };
      // A tap, or a finger that only trembled, moves nothing: not even onto the grid.
      const still = Math.hypot(asked.dx, asked.dy) < SMALLEST;
      const go = still ? { dx: 0, dy: 0, gx: undefined, gy: undefined } : h.lines ? snapMove(h.box, asked.dx, asked.dy, h.lines) : { ...asked, gx: undefined, gy: undefined };
      h.dx = go.dx;
      h.dy = go.dy;
      for (const { el, was } of h.els) el.setAttribute('transform', `translate(${go.dx} ${go.dy})${was ? ` ${was}` : ''}`);
      return showGuides(go.gx, go.gy);
    }
    // Drawing a shape, or pulling a handle: the point itself catches on the lines and the grid.
    // (Not while turning, or bending: those follow the finger freely.)
    const free = h.kind === 'resize' && (h.handle === 'turn' || h.handle === 'c');
    const at = h.lines && !free ? snapPoint(h.now, h.lines) : { ...h.now, gx: undefined, gy: undefined };
    if (h.kind === 'resize') {
      h.shape = resized(h.from, h.handle, at, Boolean(h.lines));
      drawByHand(canvas.current!, h.shape);
    } else {
      h.shape.w = at.x - h.shape.x;
      h.shape.h = at.y - h.shape.y;
      setAttrs(h.el, shapeMarkup(h.shape).attrs);
    }
    showGuides(at.gx, at.gy);
  };

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    // One finger at a time: a second touch (a palm beside the Pencil) starts nothing.
    const d = now.current.drawing;
    if (held.current || !d || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    const svg = canvas.current!;
    // Capture: the canvas keeps hearing of this finger even when it slides off the edge.
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer knows of cannot be captured; the drag still works on the canvas.
    }
    const start = pointOf(e);
    const { tool: using, style: look, snap: snapping, selected: ids } = now.current;
    const shapes = d.data.shapes;
    const linesFor = (except: string[]) => (snapping ? linesOf(shapes, except) : null);
    const base = { pointerId: e.pointerId, start, now: start };
    const make = (tag: string) => draft.current!.appendChild(document.createElementNS(SVG_NS, tag));

    if (using === 'select') {
      // A handle of the selected shape: pull that corner, bend that line, or turn it.
      const grip = (e.target as Element).closest('[data-handle]');
      const from = grip && shapes.find((s) => s.id === grip.getAttribute('data-handle-of'));
      if (grip && from) {
        // The handles hide while one is pulled, so they need not be moved by hand as well.
        const els = [...svg.querySelectorAll('[data-handle]')];
        for (const el of els) el.classList.add('is-held');
        held.current = { ...base, lines: linesFor([from.id]), kind: 'resize', handle: grip.getAttribute('data-handle')!, from, shape: from, els };
        return;
      }
      const id = (e.target as Element).closest('[data-shape]')?.getAttribute('data-shape');
      const hit = shapes.find((s) => s.id === id);
      if (!hit) {
        const el = make('rect');
        el.setAttribute('class', 'aether-area');
        held.current = { ...base, lines: null, kind: 'area', el };
        return;
      }
      // What moves: everything selected if this is one of them, else this shape and its group.
      const moving = ids.includes(hit.id) ? ids : shapes.filter((s) => s.id === hit.id || (hit.group && s.group === hit.group)).map((s) => s.id);
      const els = moving.flatMap((one) => [...svg.querySelectorAll(`[data-shape="${one}"], [data-outline="${one}"], [data-handle-of="${one}"]`)]).map((el) => ({ el, was: el.getAttribute('transform') }));
      for (const { el } of els) el.classList.add('is-held');
      held.current = { ...base, lines: linesFor(moving), kind: 'move', ids: moving, els, box: boxAround(shapes.filter((s) => moving.includes(s.id))), dx: 0, dy: 0 };
      return;
    }
    if (shapes.length >= LIMITS.shapes) return;
    if (using === 'text') {
      held.current = { ...base, lines: null, kind: 'place' };
      return;
    }
    if (using === 'pen') {
      const first = pointOf(e, true);
      const el = make('path');
      const like = newShape('pen', 0, 0, look);
      setAttrs(el, { fill: NONE, stroke: like.stroke, 'stroke-width': like.strokeWidth, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      held.current = { ...base, lines: null, kind: 'pen', pts: [first.x, first.y], el };
      return;
    }
    const lines = linesFor([]);
    const from = lines ? snapPoint(start, lines) : start;
    const shape = newShape(using, from.x, from.y, look);
    const markup = shapeMarkup(shape);
    const el = make(markup.tag);
    setAttrs(el, markup.attrs);
    held.current = { ...base, lines, kind: 'draw', shape, el };
  };

  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    h.now = pointOf(e);
    if (h.kind === 'pen') {
      // A Pencil reports faster than the screen refreshes: the browser bundles those reports, and
      // every one is wanted here, or a quick curve comes out with corners.
      const reports = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const r of reports.length ? reports : [e.nativeEvent]) {
        const p = pointOf(r, true);
        h.pts.push(p.x, p.y);
      }
    }
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  };

  /** The finger lifted (`keep` true) or the browser took the touch away (false: nothing changes). */
  const up = (e: React.PointerEvent<SVGSVGElement>, keep: boolean) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    if (frame.current) cancelAnimationFrame(frame.current);
    if (keep) h.now = pointOf(e);
    paint(); // once more, so what is held is exactly where the finger left it
    held.current = null;
    frame.current = 0;
    const moved = Math.hypot(h.now.x - h.start.x, h.now.y - h.start.y) >= SMALLEST;
    const d = now.current.drawing;

    // Take away everything that was set by hand; from here on React draws again, once.
    showGuides();
    if (h.kind === 'draw' || h.kind === 'pen' || h.kind === 'area') h.el.remove();
    if (h.kind === 'move') {
      for (const { el, was } of h.els) {
        if (was) el.setAttribute('transform', was);
        else el.removeAttribute('transform');
        el.classList.remove('is-held');
      }
    }
    if (h.kind === 'resize') {
      // Back to how React last drew it; if the pull is kept, React then draws the new shape.
      drawByHand(canvas.current!, h.from);
      for (const el of h.els) el.classList.remove('is-held');
    }
    if (!keep || !d) return;

    if (h.kind === 'pen') {
      const stroke = penFrom(h.pts, now.current.style);
      if (!stroke) return;
      reshape((all) => [...all, stroke]);
      setSelected([stroke.id]); // the pen stays in hand, for the next stroke
    } else if (h.kind === 'place') {
      const text = { ...newShape('text', h.now.x, h.now.y - TEXT_SIZE / 2, now.current.style), w: widthOf('Text', 'sans', false, TEXT_SIZE), h: TEXT_SIZE, stroke: NONE, fill: now.current.style.fill === NONE ? FIRST_STYLE.stroke : now.current.style.fill };
      reshape((all) => [...all, text]);
      setSelected([text.id]);
      setTool('select');
      setTyping(text.id);
    } else if (h.kind === 'area') {
      const area = { x: Math.min(h.start.x, h.now.x), y: Math.min(h.start.y, h.now.y), w: Math.abs(h.now.x - h.start.x), h: Math.abs(h.now.y - h.start.y) };
      const inside = moved ? d.data.shapes.filter((s) => touches(s, area)) : [];
      // A group comes whole, even if the box touched only part of it.
      setSelected(d.data.shapes.filter((s) => inside.some((t) => t.id === s.id || (t.group && t.group === s.group))).map((s) => s.id));
    } else if (h.kind === 'move') {
      setSelected(h.ids);
      if (h.dx || h.dy) reshape((all) => all.map((s) => (h.ids.includes(s.id) ? { ...s, x: s.x + h.dx, y: s.y + h.dy } : s)));
    } else if (h.kind === 'resize') {
      if (moved) reshape((all) => all.map((s) => (s.id === h.shape.id ? h.shape : s)));
    } else if (moved && (h.shape.w || h.shape.h)) {
      const shape = { ...h.shape };
      reshape((all) => [...all, shape]);
      setSelected([shape.id]);
      setTool('select'); // so the new shape can be moved or coloured straight away
    }
  };

  // ---------------------------------------------------------------- the selected shapes
  const shapes = drawing?.data.shapes ?? [];
  const chosen = shapes.filter((s) => selected.includes(s.id));
  /** The one selected shape, when there is exactly one: it shows its handles. */
  const picked = chosen.length === 1 ? chosen[0] : null;
  const grouped = chosen.some((s) => s.group);
  /** Several are selected and they are not already one whole group. */
  const canGroup = chosen.length > 1 && !(chosen[0].group && chosen.every((s) => s.group === chosen[0].group) && shapes.filter((s) => s.group === chosen[0].group).length === chosen.length);

  // The words box of a text shape just placed takes the keyboard, with "Text" selected to type over.
  useEffect(() => {
    if (!typing || picked?.id !== typing) return;
    wordsBox.current?.focus();
    wordsBox.current?.select();
  }, [typing, picked?.id]);

  /** Change the look of everything selected. Colours and outline width are also remembered for the next shape. */
  const restyle = (patch: Look) => {
    const look: Partial<Style> = {};
    if (patch.fill !== undefined) look.fill = patch.fill;
    if (patch.stroke !== undefined) look.stroke = patch.stroke;
    if (patch.strokeWidth !== undefined) look.strokeWidth = patch.strokeWidth;
    if (Object.keys(look).length) setStyle((old) => ({ ...old, ...look }));
    if (!chosen.length) return;
    // Dragging a colour or a slider sends a stream of these: one step to undo, not fifty.
    reshape((all) => all.map((s) => (selected.includes(s.id) ? { ...s, ...patch } : s)), `look:${selected.join()}:${Object.keys(patch).join()}`);
  };

  /** Change a text shape's words or typeface. Its box is made as wide as the new words are, at the size it has. */
  const retext = (patch: Partial<Pick<Shape, 'text' | 'font' | 'bold'>>) => {
    if (picked?.kind !== 'text') return;
    const next = { ...picked, ...patch };
    reshape((all) => all.map((s) => (s.id === picked.id ? { ...next, w: widthOf(next.text || 'Text', next.font, next.bold, picked.h) } : s)), `text:${picked.id}:${Object.keys(patch).join()}`);
  };

  const reorder = (toFront: boolean) => {
    if (!chosen.length) return;
    reshape((all) => {
      const rest = all.filter((s) => !selected.includes(s.id));
      const mine = all.filter((s) => selected.includes(s.id));
      return toFront ? [...rest, ...mine] : [...mine, ...rest];
    });
  };

  /** Copies of the selected shapes, a little down and to the right, on top and selected. A copied group is a new group. */
  const duplicate = useCallback(() => {
    const d = now.current.drawing;
    const from = d?.data.shapes.filter((s) => now.current.selected.includes(s.id)) ?? [];
    if (!d || !from.length || d.data.shapes.length + from.length > LIMITS.shapes) return;
    const groups = new Map<string, string>();
    const copies = from.map((s) => ({ ...s, id: newId(), x: s.x + 16, y: s.y + 16, group: s.group ? groups.get(s.group) ?? groups.set(s.group, newId()).get(s.group)! : '' }));
    reshape((all) => [...all, ...copies]);
    setSelected(copies.map((s) => s.id));
  }, [reshape]);

  const removeShapes = useCallback(() => {
    const ids = now.current.selected;
    if (!ids.length) return;
    reshape((all) => all.filter((s) => !ids.includes(s.id)));
    setSelected([]);
  }, [reshape]);

  /** Make the selected shapes one group (`together` true), or let every group among them go. */
  const group = useCallback(
    (together: boolean) => {
      const ids = now.current.selected;
      if (!ids.length || (together && ids.length < 2)) return;
      const name = together ? newId() : '';
      reshape((all) => all.map((s) => (ids.includes(s.id) ? { ...s, group: name } : s)));
    },
    [reshape],
  );

  // Keys, unless something is being typed: Delete removes what is selected; Ctrl+Z undoes,
  // Ctrl+Shift+Z or Ctrl+Y redoes, Ctrl+D duplicates, Ctrl+G groups and Ctrl+Shift+G ungroups
  // (Cmd on a Mac or an iPad keyboard).
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const at = e.target as HTMLElement | null;
      // A text box keeps its own undo; a colour or a slider is not typing.
      if (at && ((at.tagName === 'INPUT' && (at as HTMLInputElement).type === 'text') || at.tagName === 'TEXTAREA' || at.tagName === 'SELECT' || at.isContentEditable)) return;
      if (held.current) return;
      const letter = e.key.toLowerCase();
      const withCtrl = e.ctrlKey || e.metaKey;
      const some = now.current.selected.length > 0;
      if (withCtrl && letter === 'z') step(!e.shiftKey);
      else if (withCtrl && letter === 'y') step(false);
      else if (withCtrl && letter === 'd' && some) duplicate();
      else if (withCtrl && letter === 'g' && some) group(!e.shiftKey);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && some) removeShapes();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [removeShapes, step, duplicate, group]);

  // ---------------------------------------------------------------- the SVG code
  const code = drawing ? toSvg(drawing.data) : '';
  const fileStem = drawing?.name.replace(/[^\w\- ]+/g, '').trim() || 'drawing';

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied('Copied');
    } catch {
      // A browser only lets a page copy on https or localhost.
      setCopied('Copying isn’t allowed here. Use Download.');
    }
    setTimeout(() => setCopied(''), 2500);
  };
  const downloadCode = () => {
    const url = URL.createObjectURL(new Blob([code], { type: 'image/svg+xml' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileStem}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ---------------------------------------------------------------- what is on screen
  const drawingList = (
    <div className="aether-sidebar-content">
      <button type="button" className="new-chat-button" onClick={() => void startDrawing()}>
        + New drawing
      </button>
      <span className="sidebar-separator">Your drawings</span>
      <div className="chat-list">
        {drawings.map((d) => (
          <div key={d.id} className={`chat-row ${d.id === drawing?.id ? 'is-current' : ''}`}>
            <button
              type="button"
              className="chat-button"
              aria-current={d.id === drawing?.id}
              onClick={() => {
                void open(d.id).catch((err) => setError((err as Error).message));
                panel.closeOnPhone();
              }}
            >
              {d.id === drawing?.id ? drawing.name : d.name}
            </button>
            <button type="button" className="chat-delete" aria-label={`Delete drawing: ${d.name}`} title="Delete drawing" onClick={() => void removeDrawing(d)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  // What the dials show: the selected shape (the first of several), or the look the next shape will get.
  const shown = chosen[0];
  const look = shown ?? { ...style, kind: (tool === 'select' ? 'rect' : tool) as ShapeKind };
  const open1 = isOpen(look.kind);
  const title = picked ? SHAPE_KINDS.find((k) => k.id === picked.kind)?.name : chosen.length ? `${chosen.length} shapes${grouped && !canGroup ? ' (a group)' : ''}` : 'The next shape';

  return (
    <AppShell appId="aether" sidebar={{ panel, title: 'Drawings', label: 'drawing list', className: 'aether-sidebar', content: drawingList }}>
      <main className="aether">
        {error && <p className="aether-error" role="alert">{error}</p>}

        {!drawing && !loading && (
          <section className="aether-welcome">
            <h1>Draw a logo or an icon from simple shapes</h1>
            <p>Shapes, curves, words and a freehand pen on a square canvas. The SVG code is written for you as you draw, ready to copy or download.</p>
            <button type="button" className="aether-action is-main" onClick={() => void startDrawing()}>
              Start a drawing
            </button>
          </section>
        )}

        {drawing && (
          <div className="aether-work">
            <aside className="aether-tools" aria-label="Tools">
              <h2>Tools</h2>
              <div className="aether-tool-list" role="radiogroup" aria-label="Tool">
                {TOOLS.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={tool === t.id} className={`aether-tool ${tool === t.id ? 'is-on' : ''}`} title={t.hint} onClick={() => setTool(t.id)}>
                    <ToolIcon id={t.id} />
                    {t.name}
                  </button>
                ))}
              </div>
              <p className="aether-help">{TOOLS.find((t) => t.id === tool)?.hint}.</p>
            </aside>

            <section className="aether-board" aria-label="The drawing">
              <div className="aether-bar">
                <input className="aether-name" type="text" aria-label="Drawing name" value={drawing.name} maxLength={LIMITS.name} onChange={(e) => change((d) => ({ ...d, name: e.target.value }))} />
                <span className={`aether-saved is-${saveState}`} role="status">
                  {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Not saved. It will try again when you change something.'}
                </span>
                <button type="button" className={`aether-action ${snap ? 'is-on' : ''}`} aria-pressed={snap} title="When on, shapes catch on a grid and line up with each other" onClick={() => setSnap((on) => !on)}>
                  Snap {snap ? 'on' : 'off'}
                </button>
                <button type="button" className="aether-action" disabled={!steps.back} title="Take back the last change (Ctrl+Z)" onClick={() => step(true)}>Undo</button>
                <button type="button" className="aether-action" disabled={!steps.forward} title="Put back what was undone (Ctrl+Shift+Z)" onClick={() => step(false)}>Redo</button>
              </div>
              <svg
                ref={canvas}
                className={`aether-canvas is-${tool}`}
                viewBox={`0 0 ${SIZE} ${SIZE}`}
                role="img"
                aria-label={`${drawing.name}: ${shapes.length} shape${shapes.length === 1 ? '' : 's'}`}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={(e) => up(e, true)}
                onPointerCancel={(e) => up(e, false)}
              >
                {/* The filters (blur, softness) and blends in use, written by the same code as the SVG file's. Only numbers and colours from the gate go into them. */}
                <defs dangerouslySetInnerHTML={{ __html: defsOf(shapes) }} />
                {shapes.map((s) => {
                  const { tag, attrs, text } = shapeMarkup(s);
                  const drawn = createElement(tag, { key: s.id, 'data-shape': s.id, ...reactAttrs(attrs) }, text);
                  if (!isOpen(s.kind)) return drawn;
                  // Under a line or a pen stroke, an unseen wider one, so a finger can pick it up.
                  return [createElement(tag, { key: `${s.id}-grab`, 'data-shape': s.id, 'data-grab': s.id, ...reactAttrs(geometryOf(attrs)), fill: 'none', stroke: 'transparent', strokeWidth: Math.max(LINE_GRAB, s.strokeWidth), strokeLinecap: 'round', strokeLinejoin: 'round' }), drawn];
                })}
                {chosen.map((s) => (
                  <rect key={s.id} className="aether-outline" data-outline={s.id} {...outlineAttrs(s)} transform={turnOf(s) || undefined} />
                ))}
                {/* The one selected shape's handles: a small dot to see, a wide unseen ring for a finger. */}
                {picked && !picked.group && tool === 'select' && handlesOf(picked).map((h) => (
                  <g key={h.id} className={`aether-handle is-${h.id}`} data-handle={h.id} data-handle-of={picked.id}>
                    <circle cx={h.x} cy={h.y} r={24} fill="transparent" />
                    <circle className="aether-handle-dot" cx={h.x} cy={h.y} r={7} />
                  </g>
                ))}
                {/* What is made by hand lives here until the finger lifts: a shape being drawn, the selecting box, the guides. */}
                <g ref={draft} />
              </svg>
              {!shapes.length && <p className="aether-help is-under">Pick a shape on the left, then drag on the canvas.</p>}
            </section>

            <aside className="aether-props" aria-label="Properties">
              <h2>{title}</h2>
              {picked?.kind === 'text' && (
                <>
                  <label className="aether-field">
                    <span>Words</span>
                    <input ref={wordsBox} className="aether-words" type="text" value={picked.text} maxLength={LIMITS.text} onChange={(e) => retext({ text: e.target.value })} onBlur={() => setTyping('')} />
                  </label>
                  <div className="aether-field">
                    <span>Typeface</span>
                    <span className="aether-colour">
                      <select aria-label="Typeface" value={picked.font} onChange={(e) => retext({ font: e.target.value as FontId })}>
                        {FONTS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                      </select>
                      <label>
                        <input type="checkbox" checked={picked.bold} onChange={(e) => retext({ bold: e.target.checked })} /> Bold
                      </label>
                    </span>
                  </div>
                </>
              )}
              {!open1 && <Colour label={look.kind === 'text' ? 'Colour' : 'Fill'} value={look.fill} fallback={FIRST_STYLE.fill} none={NONE} onChange={(fill) => restyle({ fill })} />}
              <Colour label={open1 ? 'Colour' : 'Outline'} value={look.stroke} fallback={FIRST_STYLE.stroke} none={open1 ? undefined : NONE} onChange={(stroke) => restyle({ stroke })} />
              <Dial label={open1 ? 'Thickness' : 'Outline width'} value={look.strokeWidth} min={open1 ? 1 : 0} max={40} disabled={look.stroke === NONE} onChange={(strokeWidth) => restyle({ strokeWidth })} />
              {shown && (
                <>
                  <Colour label={open1 ? 'Blend to (along its length)' : 'Blend to'} value={shown.blend} fallback="#8db8f2" none="" onChange={(blend) => restyle({ blend })} />
                  {shown.blend && shown.kind !== 'line' && <Dial label="Blend direction" value={shown.blendAngle} min={0} max={345} step={15} unit="°" hint="0 runs left to right, 90 top to bottom" onChange={(blendAngle) => restyle({ blendAngle })} />}
                  {picked?.kind === 'rect' && <Dial label="Rounded corners" value={Math.min(picked.radius, Math.round(Math.min(picked.w, picked.h) / 2))} min={0} max={Math.round(Math.min(picked.w, picked.h) / 2)} onChange={(radius) => restyle({ radius })} />}
                  {shown.kind !== 'line' && <Dial label="Turn" value={shown.rotate} min={-180} max={180} step={snap ? 15 : 1} unit="°" hint="Or drag the dot above the shape" onChange={(rotate) => restyle({ rotate })} />}
                  <Dial label="Blur" value={shown.blur} min={0} max={LIMITS.blur} hint="Blurs the whole shape" onChange={(blur) => restyle({ blur })} />
                  <Dial label="Softness" value={shown.soft} min={0} max={LIMITS.blur} hint="A soft glow of the shape’s own colours around it" onChange={(soft) => restyle({ soft })} />
                  <Dial label="Opacity" value={Math.round(shown.opacity * 100)} min={5} max={100} step={5} unit="%" hint="Lower lets what is behind show through" onChange={(v) => restyle({ opacity: v / 100 })} />
                  <div className="aether-row">
                    {canGroup && <button type="button" className="aether-action is-on" title="Keep these together: they are picked, moved and deleted as one (Ctrl+G)" onClick={() => group(true)}>Group</button>}
                    {grouped && <button type="button" className="aether-action" title="Let these be separate shapes again (Ctrl+Shift+G)" onClick={() => group(false)}>Ungroup</button>}
                    <button type="button" className="aether-action" title="A copy (Ctrl+D)" onClick={duplicate}>Duplicate</button>
                    <button type="button" className="aether-action" onClick={() => reorder(true)}>Bring to front</button>
                    <button type="button" className="aether-action" onClick={() => reorder(false)}>Send to back</button>
                    <button type="button" className="aether-action is-danger" onClick={removeShapes}>{chosen.length > 1 ? 'Delete shapes' : 'Delete shape'}</button>
                  </div>
                </>
              )}

              <h2 className="aether-code-title">SVG code</h2>
              <p className="aether-help">Written from your drawing. It changes as you draw.</p>
              <pre className="aether-code" tabIndex={0} aria-label="SVG code">{code}</pre>
              <div className="aether-row">
                <button type="button" className="aether-action" onClick={() => void copyCode()}>Copy</button>
                <button type="button" className="aether-action" onClick={downloadCode}>Download .svg</button>
                <span className="aether-saved" role="status">{copied}</span>
              </div>
            </aside>
          </div>
        )}
      </main>
    </AppShell>
  );
}
