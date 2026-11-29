"use client";

// Eclipse: turn a picture into a 3D figure. Pick one of your Prism pictures (or a file), choose a
// quality, press Make 3D. The figure is made in the background (features/eclipse/server/figures.ts), so you can
// leave the app; it shows up in "Your figures" when it's done, ready to spin, view in AR or download.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AppShell from "@/core/shell/AppShell";
import FigureViewer from "./FigureViewer";
import FigureTools from "./FigureTools";
import { DEFAULT_ECLIPSE_QUALITY, ECLIPSE_QUALITIES, type EclipseEdits, type EclipseQualityId } from "@/features/eclipse/config";
import type { EclipseFigure } from "@/features/eclipse/server/figures";

// The bits of a Prism picture this page uses (GET /api/prism/images).
interface PrismPicture {
  id: string;
  prompt: string;
  url: string;
  mode: string;
}

type Source =
  | { kind: "prism"; picture: PrismPicture }
  | { kind: "file"; file: File; preview: string };

const POLL_MS = 3000;

const minutes = (seconds: number) =>
  seconds < 60 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

export default function Eclipse() {
  const [pictures, setPictures] = useState<PrismPicture[]>([]);
  const [figures, setFigures] = useState<EclipseFigure[]>([]);
  const [source, setSource] = useState<Source | null>(null);
  const [quality, setQuality] = useState<EclipseQualityId>(DEFAULT_ECLIPSE_QUALITY);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appleModel, setAppleModel] = useState<string | null>(null);
  // The Edit panel's live preview, and the figure's main colours (read by the viewer).
  const [preview, setPreview] = useState<EclipseEdits | null>(null);
  const [colours, setColours] = useState<[number, number, number][]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  // --- loading ---------------------------------------------------------------------------
  const loadFigures = useCallback(async () => {
    try {
      const res = await fetch("/api/eclipse/figures", { cache: "no-store" });
      if (res.ok) setFigures(await res.json());
    } catch {
      // try again on the next check
    }
  }, []);

  // First load: your figures, and your Prism pictures to pick from.
  useEffect(() => {
    fetch("/api/eclipse/figures", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((list: EclipseFigure[] | null) => {
        if (!list) return;
        setFigures(list);
        // Opened on a chosen figure (/eclipse?asset=<id>, from the library): show that one.
        const asked = new URLSearchParams(window.location.search).get("asset");
        if (asked && list.some((f) => f.id === asked)) setSelectedId(asked);
      })
      .catch(() => undefined);
    fetch("/api/prism/images")
      .then((res) => (res.ok ? res.json() : []))
      .then((list: PrismPicture[]) => setPictures(list.slice(0, 30)))
      .catch(() => undefined);
  }, []);

  // While any figure is being made, check every few seconds, and again whenever you come back.
  const anyWorking = figures.some((f) => f.status === "working");
  useEffect(() => {
    if (!anyWorking) return;
    const timer = setInterval(loadFigures, POLL_MS);
    return () => clearInterval(timer);
  }, [anyWorking, loadFigures]);
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && loadFigures();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [loadFigures]);

  // Show the newest figure until you pick another one.
  const selected = useMemo(
    () => figures.find((f) => f.id === selectedId) ?? figures[0] ?? null,
    [figures, selectedId],
  );

  // --- picking a picture ---------------------------------------------------------------------
  const pickFile = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return setError("That isn’t a picture.");
    setError(null);
    setSource((old) => {
      if (old?.kind === "file") URL.revokeObjectURL(old.preview);
      return { kind: "file", file, preview: URL.createObjectURL(file) };
    });
  };
  const pickPrism = (picture: PrismPicture) => {
    setError(null);
    setSource((old) => {
      if (old?.kind === "file") URL.revokeObjectURL(old.preview);
      return { kind: "prism", picture };
    });
    // A cut-out already has no background, so there's nothing left to remove.
    if (picture.mode === "cutout") setRemoveBackground(false);
  };

  // --- making a figure -----------------------------------------------------------------------
  const make = async () => {
    if (!source || sending) return;
    setSending(true);
    setError(null);
    const form = new FormData();
    if (source.kind === "prism") form.append("prismImageId", source.picture.id);
    else form.append("image", source.file);
    form.append("quality", quality);
    form.append("removeBackground", String(removeBackground));
    try {
      const res = await fetch("/api/eclipse/figures", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Couldn’t start the figure. Try again.");
      const figure = data as EclipseFigure;
      setFigures((all) => [figure, ...all]);
      setSelectedId(figure.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const remove = async (figure: EclipseFigure) => {
    if (!confirm(`Delete “${figure.name}” for good?`)) return;
    const res = await fetch(`/api/eclipse/figures/${figure.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return setError(data.error ?? "Couldn’t delete it.");
    }
    setFigures((all) => all.filter((f) => f.id !== figure.id));
    if (selectedId === figure.id) setSelectedId(null);
  };

  const sourcePreview = source?.kind === "prism" ? source.picture.url : source?.preview;
  const chosenQuality = ECLIPSE_QUALITIES.find((q) => q.id === quality)!;

  return (
    <AppShell appId="eclipse">
      <main className={`eclipse ${preview ? "is-editing" : ""}`}>
        {/* Left: choose a picture and settings */}
        <section className="eclipse-controls" aria-label="Make a figure">
          <h1 className="eclipse-title">Make a 3D figure</h1>
          <p className="eclipse-hint">Works best with one character, whole body in view, facing you, on a plain background.</p>

          <div className="eclipse-source">
            {sourcePreview ? (
              // eslint-disable-next-line @next/next/no-img-element -- your own picture, shown as is
              <img src={sourcePreview} alt="The picture to turn into 3D" />
            ) : (
              <button type="button" className="eclipse-drop" onClick={() => fileInput.current?.click()}>
                Choose a picture
              </button>
            )}
          </div>
          <div className="eclipse-row">
            <button type="button" className="eclipse-action" onClick={() => fileInput.current?.click()}>
              {source ? "Use a different file" : "Pick a file"}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>

          {pictures.length > 0 && (
            <div className="eclipse-section">
              <h2>From Prism</h2>
              <div className="eclipse-strip">
                {pictures.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`eclipse-thumb ${source?.kind === "prism" && source.picture.id === p.id ? "is-picked" : ""}`}
                    onClick={() => pickPrism(p)}
                    title={p.prompt}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- small thumbnail of your own picture */}
                    <img src={p.url} alt={p.prompt} loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="eclipse-section">
            <h2>Quality</h2>
            <div className="eclipse-choices" role="radiogroup" aria-label="Quality">
              {ECLIPSE_QUALITIES.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  role="radio"
                  aria-checked={quality === q.id}
                  className={quality === q.id ? "is-on" : ""}
                  onClick={() => setQuality(q.id)}
                >
                  {q.name}
                </button>
              ))}
            </div>
            <p className="eclipse-hint">{chosenQuality.note}</p>
          </div>

          <label className="eclipse-check">
            <input type="checkbox" checked={removeBackground} onChange={(e) => setRemoveBackground(e.target.checked)} />
            Remove the background first
          </label>

          <button type="button" className="eclipse-action is-main" onClick={make} disabled={!source || sending}>
            {sending ? "Starting…" : "Make 3D"}
          </button>
          {error && <p className="eclipse-error">{error}</p>}
        </section>

        {/* Right: the figure, and all your figures */}
        <section className="eclipse-stage" aria-label="Your figure">
          <div className="eclipse-view">
            {!selected && <div className="eclipse-viewer-note">Your figures will appear here.</div>}
            {selected?.status === "done" && selected.modelUrl && (
              <FigureViewer
                src={selected.modelUrl}
                poster={selected.sourceUrl}
                name={selected.name}
                iosSrc={appleModel ?? undefined}
                preview={preview}
                onColours={setColours}
              />
            )}
            {selected?.status === "working" && (
              <div className="eclipse-working">
                {/* eslint-disable-next-line @next/next/no-img-element -- the picture being turned into 3D */}
                <img src={selected.sourceUrl} alt="" />
                <div className="eclipse-ring" aria-hidden />
                <p>Making your figure… {minutes(selected.age)}</p>
                <p className="eclipse-hint">This takes a few minutes (longer the first time). You can leave the app; it keeps going.</p>
              </div>
            )}
            {selected?.status === "failed" && (
              <div className="eclipse-viewer-note">
                <p className="eclipse-error">{selected.error ?? "This figure didn’t work."}</p>
              </div>
            )}
          </div>

          {selected?.status === "done" && selected.modelUrl && (
            <div className="eclipse-details">
              <span className="eclipse-name">{selected.name}</span>
              <span className="eclipse-hint">
                {ECLIPSE_QUALITIES.find((q) => q.id === selected.quality)?.name}
                {selected.seconds ? ` · ${minutes(selected.seconds)}` : ""}
                {selected.sizeBytes ? ` · ${megabytes(selected.sizeBytes)}` : ""}
                {selected.machine ? ` · ${selected.machine}` : ""}
              </span>
              <a className="eclipse-action" href={`${selected.modelUrl}?download=1`}>
                Download .glb
              </a>
            </div>
          )}

          {selected?.status === "done" && selected.modelUrl && (
            <FigureTools
              key={selected.id}
              figure={selected}
              colours={colours}
              onPreview={setPreview}
              onAppleModel={setAppleModel}
              onCreated={(figure) => {
                setFigures((all) => [figure, ...all]);
                setSelectedId(figure.id);
              }}
            />
          )}

          {figures.length > 0 && (
            <div className="eclipse-section">
              <h2>Your figures</h2>
              <div className="eclipse-gallery">
                {figures.map((f) => (
                  <div key={f.id} className={`eclipse-card ${selected?.id === f.id ? "is-picked" : ""} is-${f.status}`}>
                    <button type="button" className="eclipse-card-pick" onClick={() => setSelectedId(f.id)} title={f.name}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- the picture it came from */}
                      <img src={f.sourceUrl} alt={f.name} loading="lazy" />
                      <span className="eclipse-badge">{f.status === "working" ? "Making…" : f.status === "failed" ? "Failed" : f.mode === "edit" ? "Edited" : "3D"}</span>
                    </button>
                    {f.status !== "working" && (
                      <button type="button" className="eclipse-card-delete" onClick={() => remove(f)} aria-label={`Delete ${f.name}`}>
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>
    </AppShell>
  );
}
