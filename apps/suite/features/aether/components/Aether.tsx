'use client';

// features/aether/components/Aether.tsx - the vector and icon maker's page (step 1 of B5: one
// drawing, a few shape tools, saved by itself).
//
// The drawing is data (features/aether/config.ts): a list of shapes. This page changes that list
// and saves it 0.7 seconds after a change; there is no Save button. The SVG code beside the canvas
// is written from the list each time it changes. It is never read back in.
//
// The rule for anything dragged here, the same as in Eos: WHILE A FINGER IS DOWN, REACT DRAWS
// NOTHING. Between down() and up() no state is set. A shape being drawn is an SVG element made by
// hand in the "draft" layer; a shape being moved gets a `transform` set by hand. Both are updated at
// most once per screen refresh (requestAnimationFrame). The list of shapes changes once, in up().

import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import AppShell from '@/core/shell/AppShell';
import useSidebar from '@/core/shell/hooks/use-sidebar';
import { boundsOf, cleanDrawing, FIRST_STYLE, LIMITS, newShape, NONE, shapeMarkup, SHAPE_KINDS, SIZE, toSvg, type DrawingData, type Shape, type ShapeKind, type Style } from '../config';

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
interface Point {
  x: number;
  y: number;
}
/** What the finger is holding, from down() to up(). Kept in a ref: changing it draws nothing. */
type Held = { pointerId: number; start: Point; now: Point } & (
  | { kind: 'draw'; shape: Shape; el: SVGElement }
  | { kind: 'move'; id: string; els: Element[] }
  | { kind: 'clear' }
);

const SVG_NS = 'http://www.w3.org/2000/svg';
/** A line is thin: an unseen band this wide lies under it so a finger can pick it up. */
const LINE_GRAB = 28;
/** A press that moved less than this is a tap, not a shape. */
const SMALLEST = 4;

const setAttrs = (el: Element, attrs: Record<string, string | number>) => {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
};
/** shapeMarkup's attributes under the names React wants ("stroke-width" is strokeWidth). */
const reactAttrs = (attrs: Record<string, string | number>) => Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), v]));

const TOOLS: { id: Tool; name: string; hint: string }[] = [
  { id: 'select', name: 'Select', hint: 'Tap a shape to pick it; drag to move it' },
  ...SHAPE_KINDS.map((k) => ({ id: k.id as Tool, name: k.name, hint: `Drag on the canvas to draw ${k.id === 'ellipse' ? 'an' : 'a'} ${k.name.toLowerCase()}` })),
];

function Colour({ label, value, fallback, canBeNone, onChange }: { label: string; value: string; fallback: string; canBeNone: boolean; onChange: (v: string) => void }) {
  return (
    <div className="aether-field">
      <span>{label}</span>
      <span className="aether-colour">
        <input type="color" aria-label={label} value={value === NONE ? fallback : value} disabled={value === NONE} onChange={(e) => onChange(e.target.value)} />
        {canBeNone && (
          <label>
            <input type="checkbox" checked={value === NONE} onChange={(e) => onChange(e.target.checked ? NONE : fallback)} /> None
          </label>
        )}
      </span>
    </div>
  );
}

export default function Aether() {
  const panel = useSidebar();
  const [drawings, setDrawings] = useState<Summary[]>([]);
  const [drawing, setDrawing] = useState<Open | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [tool, setTool] = useState<Tool>('rect');
  const [selected, setSelected] = useState<string | null>(null);
  /** The look the next shape gets. */
  const [style, setStyle] = useState<Style>(FIRST_STYLE);
  const [copied, setCopied] = useState('');

  const canvas = useRef<SVGSVGElement>(null);
  const draft = useRef<SVGGElement>(null);
  const held = useRef<Held | null>(null);
  const frame = useRef(0);

  // What the handlers below need the newest of, without being made again on every change.
  const now = useRef({ drawing, tool, style, selected });
  useEffect(() => {
    now.current = { drawing, tool, style, selected };
  }, [drawing, tool, style, selected]);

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

  /** Every change to the drawing goes through here, and through the gate (cleanDrawing). */
  const change = useCallback((fn: (d: Open) => Open) => {
    unsaved.current = true;
    setSaveState('saving');
    setDrawing((d) => {
      if (!d) return d;
      const next = fn(d);
      return next.data === d.data ? next : { ...next, data: cleanDrawing(next.data) };
    });
  }, []);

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
      setDrawing({ id: full.id, name: full.name, data: full.data });
      setSelected(null);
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
    setSelected(null);
    if (rest[0]) void open(rest[0].id).catch((err) => setError((err as Error).message));
    else window.history.replaceState(null, '', '/aether');
  };

  // ---------------------------------------------------------------- drawing and moving, by hand
  /** Where a pointer is, in the canvas's own units (0 to SIZE), whatever size the canvas is shown at. */
  const pointOf = (e: { clientX: number; clientY: number }): Point => {
    const box = canvas.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - box.left) / box.width) * SIZE), y: Math.round(((e.clientY - box.top) / box.height) * SIZE) };
  };

  /** Put what is held where the finger now is. Sets attributes by hand; React is not involved. */
  const paint = () => {
    frame.current = 0;
    const h = held.current;
    if (!h || h.kind === 'clear') return;
    const dx = h.now.x - h.start.x;
    const dy = h.now.y - h.start.y;
    if (h.kind === 'move') {
      for (const el of h.els) el.setAttribute('transform', `translate(${dx} ${dy})`);
    } else {
      h.shape.w = dx;
      h.shape.h = dy;
      setAttrs(h.el, shapeMarkup(h.shape).attrs);
    }
  };

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    // One finger at a time: a second touch (a palm beside the Pencil) starts nothing.
    if (held.current || !now.current.drawing || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    const svg = canvas.current!;
    // Capture: the canvas keeps hearing of this finger even when it slides off the edge.
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      // A pointer the browser no longer knows of cannot be captured; the drag still works on the canvas.
    }
    const start = pointOf(e);
    const base = { pointerId: e.pointerId, start, now: start };
    const { tool: using, style: look } = now.current;
    if (using === 'select') {
      const id = (e.target as Element).closest('[data-shape]')?.getAttribute('data-shape');
      if (!id) held.current = { ...base, kind: 'clear' };
      else {
        const els = [...svg.querySelectorAll(`[data-shape="${id}"], [data-outline="${id}"]`)];
        for (const el of els) el.classList.add('is-held');
        held.current = { ...base, kind: 'move', id, els };
      }
      return;
    }
    if (now.current.drawing.data.shapes.length >= LIMITS.shapes) return;
    const shape = newShape(using, start.x, start.y, look);
    const markup = shapeMarkup(shape);
    const el = document.createElementNS(SVG_NS, markup.tag);
    setAttrs(el, markup.attrs);
    draft.current!.appendChild(el);
    held.current = { ...base, kind: 'draw', shape, el };
  };

  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    h.now = pointOf(e);
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  };

  /** The finger lifted (`keep` true) or the browser took the touch away (false: nothing changes). */
  const up = (e: React.PointerEvent<SVGSVGElement>, keep: boolean) => {
    const h = held.current;
    if (!h || e.pointerId !== h.pointerId) return;
    held.current = null;
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    if (keep) h.now = pointOf(e);
    const dx = h.now.x - h.start.x;
    const dy = h.now.y - h.start.y;
    const moved = Math.hypot(dx, dy) >= SMALLEST;

    // Take away everything that was set by hand; from here on React draws again, once.
    if (h.kind === 'draw') h.el.remove();
    if (h.kind === 'move') {
      for (const el of h.els) {
        el.removeAttribute('transform');
        el.classList.remove('is-held');
      }
    }
    if (!keep) return;

    if (h.kind === 'clear') setSelected(null);
    else if (h.kind === 'move') {
      setSelected(h.id);
      if (moved) change((d) => ({ ...d, data: { ...d.data, shapes: d.data.shapes.map((s) => (s.id === h.id ? { ...s, x: s.x + dx, y: s.y + dy } : s)) } }));
    } else if (moved) {
      const shape = { ...h.shape, w: dx, h: dy };
      change((d) => ({ ...d, data: { ...d.data, shapes: [...d.data.shapes, shape] } }));
      setSelected(shape.id);
      setTool('select'); // so the new shape can be moved or coloured straight away
    }
  };

  // ---------------------------------------------------------------- the selected shape
  const shapes = drawing?.data.shapes ?? [];
  const picked = shapes.find((s) => s.id === selected) ?? null;

  /** Change the selected shape's look, and remember it for the next shape. */
  const restyle = (patch: Partial<Pick<Shape, 'fill' | 'stroke' | 'strokeWidth' | 'radius'>>) => {
    const { radius: _radius, ...look } = patch;
    void _radius;
    if (Object.keys(look).length) setStyle((old) => ({ ...old, ...look }));
    if (!picked) return;
    change((d) => ({ ...d, data: { ...d.data, shapes: d.data.shapes.map((s) => (s.id === picked.id ? { ...s, ...patch } : s)) } }));
  };

  const reorder = (toFront: boolean) => {
    if (!picked) return;
    change((d) => {
      const rest = d.data.shapes.filter((s) => s.id !== picked.id);
      return { ...d, data: { ...d.data, shapes: toFront ? [...rest, picked] : [picked, ...rest] } };
    });
  };

  const removeShape = useCallback(() => {
    const id = now.current.selected;
    if (!id) return;
    change((d) => ({ ...d, data: { ...d.data, shapes: d.data.shapes.filter((s) => s.id !== id) } }));
    setSelected(null);
  }, [change]);

  // The Delete key removes the selected shape, unless something is being typed.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const at = e.target as HTMLElement | null;
      if (at && (at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.isContentEditable)) return;
      if (!now.current.selected || held.current) return;
      e.preventDefault();
      removeShape();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [removeShape]);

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

  const look = picked ?? { ...style, kind: tool === 'select' ? 'rect' : tool, radius: 0 };
  const outline = picked && boundsOf(picked);

  return (
    // Lumen's frame until Aether has its own mark and colours (core/shell/apps.ts); then appId="aether".
    <AppShell appId="lumen" sidebar={{ panel, title: 'Drawings', label: 'drawing list', className: 'aether-sidebar', content: drawingList }}>
      <main className="aether">
        {error && <p className="aether-error" role="alert">{error}</p>}

        {!drawing && !loading && (
          <section className="aether-welcome">
            <h1>Draw a logo or an icon from simple shapes</h1>
            <p>Rectangles, ellipses and lines on a square canvas. The SVG code is written for you as you draw, ready to copy or download.</p>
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
                    <span className={`aether-glyph is-${t.id}`} aria-hidden="true" />
                    {t.name}
                  </button>
                ))}
              </div>
              <p className="aether-help">{TOOLS.find((t) => t.id === tool)?.hint}.</p>
            </aside>

            <section className="aether-board" aria-label="The drawing">
              <div className="aether-bar">
                <input className="aether-name" aria-label="Drawing name" value={drawing.name} maxLength={LIMITS.name} onChange={(e) => change((d) => ({ ...d, name: e.target.value }))} />
                <span className={`aether-saved is-${saveState}`} role="status">
                  {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Not saved. It will try again when you change something.'}
                </span>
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
                {shapes.map((s) => {
                  const { tag, attrs } = shapeMarkup(s);
                  const drawn = createElement(tag, { key: s.id, 'data-shape': s.id, ...reactAttrs(attrs) });
                  if (s.kind !== 'line') return drawn;
                  // Under a line, an unseen wider one, so a finger can pick the line up.
                  return [createElement('line', { key: `${s.id}-grab`, 'data-shape': s.id, x1: attrs.x1, y1: attrs.y1, x2: attrs.x2, y2: attrs.y2, stroke: 'transparent', strokeWidth: Math.max(LINE_GRAB, s.strokeWidth), strokeLinecap: 'round' }), drawn];
                })}
                {outline && <rect className="aether-outline" data-outline={picked.id} x={outline.x - 3} y={outline.y - 3} width={outline.w + 6} height={outline.h + 6} />}
                {/* A shape being drawn lives here, made and changed by hand, until the finger lifts. */}
                <g ref={draft} />
              </svg>
              {!shapes.length && <p className="aether-help is-under">Pick a shape on the left, then drag on the canvas.</p>}
            </section>

            <aside className="aether-props" aria-label="Properties">
              <h2>{picked ? SHAPE_KINDS.find((k) => k.id === picked.kind)?.name : 'The next shape'}</h2>
              {look.kind !== 'line' && <Colour label="Fill" value={look.fill} fallback={FIRST_STYLE.fill} canBeNone onChange={(fill) => restyle({ fill })} />}
              <Colour label="Outline" value={look.stroke} fallback={FIRST_STYLE.stroke} canBeNone={look.kind !== 'line'} onChange={(stroke) => restyle({ stroke })} />
              <label className="aether-field">
                <span>Outline width</span>
                <input type="range" min={look.kind === 'line' ? 1 : 0} max={40} step={1} value={look.strokeWidth} disabled={look.stroke === NONE} onChange={(e) => restyle({ strokeWidth: Number(e.target.value) })} />
              </label>
              {picked?.kind === 'rect' && (
                <label className="aether-field">
                  <span>Rounded corners</span>
                  <input type="range" min={0} max={Math.round(Math.min(picked.w, picked.h) / 2)} step={1} value={Math.min(picked.radius, Math.round(Math.min(picked.w, picked.h) / 2))} onChange={(e) => restyle({ radius: Number(e.target.value) })} />
                </label>
              )}
              {picked && (
                <div className="aether-row">
                  <button type="button" className="aether-action" onClick={() => reorder(true)}>Bring to front</button>
                  <button type="button" className="aether-action" onClick={() => reorder(false)}>Send to back</button>
                  <button type="button" className="aether-action is-danger" onClick={removeShape}>Delete shape</button>
                </div>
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
