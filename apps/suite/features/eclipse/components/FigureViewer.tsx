"use client";

// Shows a .glb you can spin with a finger (or the mouse), zoom, and on an iPhone open in AR.
// It uses Google's <model-viewer>, a ready-made web component. Its one file (with three.js, the
// 3D engine, built in) is kept in public/vendor, so it works without the internet or npm install.
//
// Live preview for the Edit panel: `preview` turns and tips the figure (model-viewer's
// "orientation" rotates the same way Blender does: yaw = turn, pitch = tip) and repaints its
// colour pictures with the same maths Blender will use (colour.ts). Nothing is saved until you
// press "Save as new figure".

import { useEffect, useRef, useState } from "react";
import type { EclipseEdits } from "@/features/eclipse/config";
import { changesColour, mainColours, shiftPixels } from "./colour";

const SCRIPT = "/vendor/model-viewer-4.4.0.min.js";
/** Size the colour pictures are repainted at for the preview (the saved figure keeps full size). */
const PREVIEW_TEXTURE = 1024;

// Tell TypeScript about the <model-viewer> tag and the settings we use on it.
declare module "react" {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      "model-viewer": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        poster?: string;
        alt?: string;
        ar?: boolean | "";
        "ar-modes"?: string;
        "ios-src"?: string;
        "camera-controls"?: boolean | "";
        "auto-rotate"?: boolean | "";
        "touch-action"?: string;
        "shadow-intensity"?: string;
        exposure?: string;
        "environment-image"?: string;
        orientation?: string;
      };
    }
  }
}

// The parts of model-viewer's scene API we use.
interface MvTexture {
  source: { createThumbnail(width: number, height: number): Promise<string> };
}
interface MvTextureInfo {
  texture: MvTexture | null;
  setTexture(texture: MvTexture | null): void;
}
interface MvMaterial {
  pbrMetallicRoughness: { baseColorTexture: MvTextureInfo };
}
interface MvElement extends HTMLElement {
  model?: { materials: MvMaterial[] };
  createTexture(uri: string, type?: string): Promise<MvTexture>;
}

// Load the script once for the whole app, however many viewers there are.
let loading: Promise<void> | null = null;
function loadModelViewer(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (customElements.get("model-viewer")) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.type = "module";
    tag.src = SCRIPT;
    tag.onload = () => customElements.whenDefined("model-viewer").then(() => resolve());
    tag.onerror = () => {
      loading = null;
      reject(new Error("The 3D viewer didn’t load."));
    };
    document.head.appendChild(tag);
  });
  return loading;
}

/** One colour picture of the figure: its original texture and pixels, to repaint from. */
interface Paintable {
  info: MvTextureInfo;
  original: MvTexture;
  pixels: ImageData;
  /** The last preview texture we made, so we don't stack them. */
  url: string | null;
}

async function readPixels(texture: MvTexture): Promise<ImageData> {
  const dataUrl = await texture.source.createThumbnail(PREVIEW_TEXTURE, PREVIEW_TEXTURE);
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function toBlobUrl(pixels: ImageData, data: Uint8ClampedArray): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(data), pixels.width, pixels.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return URL.createObjectURL(blob!);
}

export default function FigureViewer({
  src,
  poster,
  name,
  iosSrc,
  preview,
  onColours,
}: {
  src: string;
  poster?: string;
  name: string;
  /** The same figure as a .usdz (from Download as… > USDZ), for sharper AR on iPhone. */
  iosSrc?: string;
  /** Edits to show live (turn, tip, colour). null = the figure as it is. */
  preview?: EclipseEdits | null;
  /** The figure's main colours, once read (for the Edit panel's swatches). */
  onColours?: (colours: [number, number, number][]) => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">(
    typeof window !== "undefined" && customElements.get("model-viewer") ? "ready" : "loading",
  );
  const viewer = useRef<MvElement | null>(null);
  const paintables = useRef<Paintable[] | null>(null);
  const [modelLoaded, setModelLoaded] = useState(0);

  useEffect(() => {
    let alive = true;
    loadModelViewer().then(
      () => alive && setState("ready"),
      () => alive && setState("failed"),
    );
    return () => {
      alive = false;
    };
  }, []);

  // When the figure loads: remember its colour pictures, and report its main colours.
  useEffect(() => {
    const el = viewer.current;
    if (!el || state !== "ready") return;
    const onLoad = async () => {
      paintables.current = null;
      const found: Paintable[] = [];
      for (const material of el.model?.materials ?? []) {
        const info = material.pbrMetallicRoughness.baseColorTexture;
        if (!info?.texture) continue;
        try {
          found.push({ info, original: info.texture, pixels: await readPixels(info.texture), url: null });
        } catch {
          // a picture we can't read just isn't previewed
        }
      }
      paintables.current = found;
      if (found[0]) onColours?.(mainColours(found[0].pixels.data));
      setModelLoaded((n) => n + 1);
    };
    el.addEventListener("load", onLoad);
    return () => el.removeEventListener("load", onLoad);
  }, [state, src, onColours]);

  // Repaint the colours for the preview (a moment after the sliders stop, so dragging stays smooth).
  const colourKey = preview && changesColour(preview) ? `${preview.hue}|${preview.saturation}|${preview.brightness}` : "";
  useEffect(() => {
    const el = viewer.current;
    const list = paintables.current;
    if (!el || !list?.length) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      for (const p of list) {
        if (cancelled) return;
        if (!colourKey) {
          p.info.setTexture(p.original);
        } else {
          const [hue, saturation, brightness] = colourKey.split("|").map(Number);
          const url = await toBlobUrl(p.pixels, shiftPixels(p.pixels.data, { hue, saturation, brightness }));
          if (cancelled) return URL.revokeObjectURL(url);
          p.info.setTexture(await el.createTexture(url));
          if (p.url) URL.revokeObjectURL(p.url);
          p.url = url;
        }
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [colourKey, modelLoaded]);

  if (state === "failed") return <div className="eclipse-viewer-note">The 3D viewer didn’t load. Reload the page to try again.</div>;
  if (state === "loading") return <div className="eclipse-viewer-note">Getting the viewer ready…</div>;

  // roll pitch yaw: Blender's tip forward = pitch, turn = yaw.
  const orientation = `0deg ${preview?.tipForward ?? 0}deg ${preview?.turn ?? 0}deg`;
  const editing = Boolean(preview);

  return (
    <model-viewer
      key={src}
      ref={(el: HTMLElement | null) => {
        viewer.current = el as MvElement | null;
      }}
      className="eclipse-viewer"
      src={src}
      poster={poster}
      alt={`3D figure: ${name}`}
      camera-controls=""
      {...(editing ? {} : { "auto-rotate": "" })}
      touch-action="pan-y"
      shadow-intensity="1"
      exposure="1"
      environment-image="neutral"
      orientation={orientation}
      ar=""
      ar-modes="quick-look webxr scene-viewer"
      ios-src={iosSrc}
    />
  );
}
