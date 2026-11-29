"use client";

// Under a finished figure: Edit (turn, stand up, simplify, recolour → a new figure) and
// Download as (STL for 3D printing, USDZ, FBX, OBJ). Both are done by Blender on the PC
// (features/eclipse/server/blender.ts), in the background, so you can leave the page while they run.

import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_PRINT,
  ECLIPSE_FORMATS,
  NO_EDITS,
  hasEdits,
  type EclipseEdits,
  type EclipseFormat,
  type EclipsePrintOptions,
} from "@/features/eclipse/config";
import type { EclipseFigure } from "@/features/eclipse/server/figures";
import type { EclipseExport } from "@/features/eclipse/server/exports";
import { changesColour, shiftPixel, toHex } from "./colour";

const POLL_MS = 2500;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

const SIMPLIFY = [
  { value: 1, label: "All detail" },
  { value: 0.5, label: "Half" },
  { value: 0.25, label: "Quarter" },
  { value: 0.1, label: "Tenth" },
];
/** Blender turns counter-clockwise (seen from above) for a positive turn. */
function turnWords(turn: number): string {
  const t = ((turn % 360) + 540) % 360 - 180; // -180..180
  if (Math.abs(Math.abs(t) - 180) < 1) return "Turned around: it now faces away from you";
  if (Math.abs(t - 90) < 1) return "Turned a quarter: its front now faces to your right";
  if (Math.abs(t + 90) < 1) return "Turned a quarter: its front now faces to your left";
  return `Turned ${Math.abs(t)}°`;
}

/** What the edits will do, in plain words (also the parts the live preview can't show). */
function describe(e: EclipseEdits): string[] {
  const lines: string[] = [];
  if (e.turn) lines.push(turnWords(e.turn));
  if (e.tipForward) lines.push(`Tipped ${Math.abs(e.tipForward)}° ${e.tipForward > 0 ? "forward" : "back"}`);
  if (e.simplify < 1) {
    lines.push(`Keeps ${Math.round(e.simplify * 100)}% of the shape’s triangles: a smaller file, slightly softer edges (not shown in the preview)`);
  }
  if (e.textureSize) lines.push(`Textures made smaller, to at most ${e.textureSize} px (not shown in the preview)`);
  if (e.hue) lines.push(`Colours moved ${Math.abs(e.hue)}° ${e.hue > 0 ? "forward" : "back"} around the colour wheel`);
  if (e.saturation !== 1) lines.push(e.saturation === 0 ? "All colour removed (greyscale)" : `Colours ${e.saturation > 1 ? "more vivid" : "softer"} (${Math.round(e.saturation * 100)}%)`);
  if (e.brightness !== 1) lines.push(`${e.brightness > 1 ? "Brighter" : "Darker"} (${Math.round(e.brightness * 100)}%)`);
  return lines;
}

const TEXTURES = [
  { value: 0, label: "As is" },
  { value: 2048, label: "2K" },
  { value: 1024, label: "1K" },
  { value: 512, label: "512" },
];

export default function FigureTools({
  figure,
  colours,
  onPreview,
  onCreated,
  onAppleModel,
}: {
  figure: EclipseFigure;
  /** The figure's main colours (read by the viewer), for the before → after swatches. */
  colours: [number, number, number][];
  /** Show these edits live on the figure (null = show it as it is). */
  onPreview: (edits: EclipseEdits | null) => void;
  /** A new (edited) figure was started: show it. */
  onCreated: (figure: EclipseFigure) => void;
  /** The figure's USDZ, once there is one, for AR on iPhone. */
  onAppleModel: (url: string | null) => void;
}) {
  const [open, setOpen] = useState<"edit" | "download" | null>(null);
  const [edits, setEdits] = useState<EclipseEdits>(NO_EDITS);
  const [print, setPrint] = useState<EclipsePrintOptions>(DEFAULT_PRINT);
  const [exports, setExports] = useState<EclipseExport[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);

  // Live preview: while the Edit panel is open, the figure above shows the edits.
  useEffect(() => {
    onPreview(open === "edit" && !showOriginal ? edits : null);
  }, [open, edits, showOriginal, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const change = (part: Partial<EclipseEdits>) => setEdits((e) => ({ ...e, ...part }));

  // --- exports: load, and keep checking while one is being made -------------------------------
  const loadExports = useCallback(async () => {
    try {
      const res = await fetch(`/api/eclipse/figures/${figure.id}/exports`, { cache: "no-store" });
      if (res.ok) setExports(await res.json());
    } catch {
      // try again next time
    }
  }, [figure.id]);

  useEffect(() => {
    fetch(`/api/eclipse/figures/${figure.id}/exports`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : []))
      .then((list: EclipseExport[]) => setExports(list))
      .catch(() => undefined);
  }, [figure.id]);

  const working = exports.some((x) => x.status === "working");
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(loadExports, POLL_MS);
    return () => clearInterval(timer);
  }, [working, loadExports]);

  const apple = exports.find((x) => x.format === "usdz" && x.status === "done")?.url ?? null;
  useEffect(() => onAppleModel(apple ? `${apple}?view=1` : null), [apple, onAppleModel]);

  // The newest export of a format (for STL: with these print settings).
  const latest = (format: EclipseFormat) =>
    exports.find(
      (x) =>
        x.format === format &&
        (format !== "stl" ||
          (x.options.heightMm === print.heightMm && x.options.base === print.base && x.options.solid === print.solid)),
    );

  // --- actions -------------------------------------------------------------------------------------
  const saveEdits = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/eclipse/figures/${figure.id}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edits),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn’t start the edit.");
      setEdits(NO_EDITS);
      setOpen(null);
      onCreated(data as EclipseFigure);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const makeExport = async (format: EclipseFormat) => {
    setError(null);
    try {
      const res = await fetch(`/api/eclipse/figures/${figure.id}/exports`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format, options: format === "stl" ? print : undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn’t start it.");
      setExports((all) => [data as EclipseExport, ...all.filter((x) => x.id !== (data as EclipseExport).id)]);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const turnLabel = edits.turn === 0 ? "facing you, as made" : turnWords(edits.turn).replace(/^Turned[^:]*: /, "");
  const tipLabel = edits.tipForward === 0 ? "Standing as made" : `Tipped ${edits.tipForward > 0 ? "forward" : "back"} ${Math.abs(edits.tipForward)}°`;

  return (
    <div className="eclipse-tools">
      <div className="eclipse-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={open === "edit"} className={open === "edit" ? "is-on" : ""} onClick={() => setOpen(open === "edit" ? null : "edit")}>
          Edit
        </button>
        <button type="button" role="tab" aria-selected={open === "download"} className={open === "download" ? "is-on" : ""} onClick={() => setOpen(open === "download" ? null : "download")}>
          Download as…
        </button>
      </div>

      {open === "edit" && (
        <div className="eclipse-panel">
          <div className="eclipse-field">
            <span>Turn <small>{turnLabel}</small></span>
            <div className="eclipse-row">
              <button type="button" className="eclipse-chip" onClick={() => change({ turn: ((edits.turn + 90 + 540) % 360) - 180 })}>⟲ 90°</button>
              <button type="button" className="eclipse-chip" onClick={() => change({ turn: ((edits.turn - 90 + 540) % 360) - 180 })}>⟳ 90°</button>
              <button type="button" className="eclipse-chip" onClick={() => change({ turn: ((edits.turn + 180 + 540) % 360) - 180 })}>180°</button>
            </div>
          </div>
          <div className="eclipse-field">
            <span>Stand it up <small>{tipLabel}</small></span>
            <div className="eclipse-row">
              <button type="button" className="eclipse-chip" onClick={() => change({ tipForward: Math.max(-180, edits.tipForward - 90) })}>Tip back 90°</button>
              <button type="button" className="eclipse-chip" onClick={() => change({ tipForward: Math.min(180, edits.tipForward + 90) })}>Tip forward 90°</button>
            </div>
          </div>
          <div className="eclipse-field">
            <span>Detail <small>fewer triangles = smaller file</small></span>
            <div className="eclipse-choices">
              {SIMPLIFY.map((o) => (
                <button key={o.value} type="button" className={edits.simplify === o.value ? "is-on" : ""} onClick={() => change({ simplify: o.value })}>{o.label}</button>
              ))}
            </div>
          </div>
          <div className="eclipse-field">
            <span>Texture size</span>
            <div className="eclipse-choices">
              {TEXTURES.map((o) => (
                <button key={o.value} type="button" className={edits.textureSize === o.value ? "is-on" : ""} onClick={() => change({ textureSize: o.value })}>{o.label}</button>
              ))}
            </div>
          </div>
          <label className="eclipse-slider">
            <span>Colour <small>{edits.hue === 0 ? "unchanged" : `${edits.hue > 0 ? "+" : ""}${edits.hue}°`}</small></span>
            <input type="range" min={-180} max={180} step={5} value={edits.hue} onChange={(e) => change({ hue: Number(e.target.value) })}
              style={{ background: "linear-gradient(90deg, hsl(0 70% 55%), hsl(60 70% 55%), hsl(120 70% 55%), hsl(180 70% 55%), hsl(240 70% 55%), hsl(300 70% 55%), hsl(360 70% 55%))" }} />
          </label>
          <label className="eclipse-slider">
            <span>Vividness <small>{Math.round(edits.saturation * 100)}%</small></span>
            <input type="range" min={0} max={2} step={0.05} value={edits.saturation} onChange={(e) => change({ saturation: Number(e.target.value) })} />
          </label>
          <label className="eclipse-slider">
            <span>Brightness <small>{Math.round(edits.brightness * 100)}%</small></span>
            <input type="range" min={0.3} max={2} step={0.05} value={edits.brightness} onChange={(e) => change({ brightness: Number(e.target.value) })} />
          </label>
          {colours.length > 0 && (
            <div className="eclipse-field">
              <span>Main colours <small>{changesColour(edits) ? "before → after" : "move a colour slider to see them change"}</small></span>
              <div className="eclipse-swatches">
                {colours.map((c, i) => {
                  const after = shiftPixel(c[0], c[1], c[2], edits);
                  return (
                    <span key={i} className="eclipse-swatch">
                      <i style={{ background: toHex(c) }} title={`Now ${toHex(c)}`} />
                      {changesColour(edits) && (
                        <>
                          <b aria-hidden>→</b>
                          <i style={{ background: toHex(after) }} title={`After ${toHex(after)}`} />
                        </>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div className="eclipse-summary">
            <strong>{hasEdits(edits) ? "What will change" : "Nothing changed yet"}</strong>
            {hasEdits(edits) ? (
              <ul>
                {describe(edits).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="eclipse-hint">Changes show on the figure above as you make them.</p>
            )}
          </div>

          <div className="eclipse-row">
            <button
              type="button"
              className="eclipse-action"
              disabled={!hasEdits(edits)}
              onPointerDown={() => setShowOriginal(true)}
              onPointerUp={() => setShowOriginal(false)}
              onPointerLeave={() => setShowOriginal(false)}
              onPointerCancel={() => setShowOriginal(false)}
              onContextMenu={(e) => e.preventDefault()}
            >
              {showOriginal ? "Showing original" : "Hold to compare"}
            </button>
            <button type="button" className="eclipse-action" onClick={() => setEdits(NO_EDITS)} disabled={!hasEdits(edits) || busy}>Reset</button>
            <button type="button" className="eclipse-action is-main" onClick={saveEdits} disabled={!hasEdits(edits) || busy}>
              {busy ? "Starting…" : "Save as new figure"}
            </button>
          </div>
          <p className="eclipse-hint">The original stays as it is. The edited copy appears in Your figures in a few seconds.</p>
        </div>
      )}

      {open === "download" && (
        <div className="eclipse-panel">
          {ECLIPSE_FORMATS.map((format) => {
            const done = latest(format.id);
            return (
              <div key={format.id} className="eclipse-format">
                <div className="eclipse-format-head">
                  <strong>{format.name}</strong>
                  <span className="eclipse-hint">{format.note}</span>
                </div>
                {format.id === "stl" && (
                  <div className="eclipse-print">
                    <label>
                      Height
                      <input type="number" inputMode="numeric" min={10} max={1000} value={print.heightMm}
                        onChange={(e) => setPrint((p) => ({ ...p, heightMm: Math.min(1000, Math.max(10, Number(e.target.value) || 10)) }))} />
                      mm
                    </label>
                    <label className="eclipse-check">
                      <input type="checkbox" checked={print.base} onChange={(e) => setPrint((p) => ({ ...p, base: e.target.checked }))} />
                      Add a stand
                    </label>
                    <label className="eclipse-check">
                      <input type="checkbox" checked={print.solid} onChange={(e) => setPrint((p) => ({ ...p, solid: e.target.checked }))} />
                      Make it solid
                    </label>
                  </div>
                )}
                <div className="eclipse-row">
                  {done?.status === "done" && done.url ? (
                    <a className="eclipse-action is-main" href={done.url}>
                      Download{done.sizeBytes ? ` (${megabytes(done.sizeBytes)})` : ""}
                    </a>
                  ) : done?.status === "working" ? (
                    <button type="button" className="eclipse-action" disabled>Making…</button>
                  ) : (
                    <button type="button" className="eclipse-action" onClick={() => makeExport(format.id)}>
                      {done?.status === "failed" ? "Try again" : "Make"}
                    </button>
                  )}
                  {done?.status === "done" && done.sizeMm && (
                    <span className="eclipse-hint">
                      {done.sizeMm.map((n) => Math.round(n)).join(" × ")} mm
                    </span>
                  )}
                </div>
                {done?.status === "failed" && <p className="eclipse-error">{done.error}</p>}
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="eclipse-error">{error}</p>}
    </div>
  );
}
