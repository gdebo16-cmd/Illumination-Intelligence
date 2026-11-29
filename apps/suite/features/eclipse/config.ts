// Eclipse's settings, readable by both the page and the server.
//
// Quality decides how detailed the finished figure is. Higher quality means a sharper
// texture (the painted "skin" wrapped around the shape) and more triangles in the shape
// itself, so it takes longer to make and the file is bigger.

export type EclipseQualityId = 'quick' | 'standard' | 'best';

export interface EclipseQuality {
  id: EclipseQualityId;
  name: string;
  note: string;
  /** Texture size in pixels (square). The template's own default is 4096. */
  textureSize: number;
  /** How many triangles the shape is cut down to. The template's own default is 700,000. */
  faces: number;
  /**
   * How finely the shape is worked out, in steps along each side (1024 to 2048). This is what decides
   * how long a figure takes: the two slowest steps work on every bit of the surface at this fineness,
   * so a big, round, solid thing at 1536 can take half an hour where 1024 takes a few minutes.
   */
  shapeDetail: number;
}

export const ECLIPSE_QUALITIES: readonly EclipseQuality[] = [
  { id: 'quick', name: 'Quick', note: 'Smaller file, softer details. Good for trying ideas.', textureSize: 1024, faces: 150_000, shapeDetail: 1024 },
  { id: 'standard', name: 'Standard', note: 'A good balance for most figures.', textureSize: 2048, faces: 400_000, shapeDetail: 1280 },
  { id: 'best', name: 'Best', note: 'Sharpest texture and shape. Slowest, biggest file.', textureSize: 4096, faces: 700_000, shapeDetail: 1536 },
];

export const DEFAULT_ECLIPSE_QUALITY: EclipseQualityId = 'standard';

export const findEclipseQuality = (id: unknown): EclipseQuality =>
  ECLIPSE_QUALITIES.find((q) => q.id === id) ?? ECLIPSE_QUALITIES.find((q) => q.id === DEFAULT_ECLIPSE_QUALITY)!;

// --- Blender tools (features/eclipse/server/blender.ts) ---------------------------------------------------
// Edits make a NEW figure (the original is kept). Exports make a file in another format.

export interface EclipseEdits {
  /** Turn it around, in degrees (spin). */
  turn: number;
  /** Tip it forward (+) or back (-), in degrees: stands up a figure that came out lying down. */
  tipForward: number;
  /** How much of the shape's detail to keep, 0.05..1 (1 = all of it). */
  simplify: number;
  /** Largest texture side in pixels; 0 = leave as is. */
  textureSize: number;
  /** Colour wheel turn in degrees, -180..180. */
  hue: number;
  /** 0 (grey) .. 2 (twice as vivid); 1 = unchanged. */
  saturation: number;
  /** 0.3 .. 2; 1 = unchanged. */
  brightness: number;
}

export const NO_EDITS: EclipseEdits = { turn: 0, tipForward: 0, simplify: 1, textureSize: 0, hue: 0, saturation: 1, brightness: 1 };

const clamp = (n: unknown, lo: number, hi: number, fallback: number) => {
  const x = Number(n);
  return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback;
};

/** Edits as sent by the page, made safe (numbers in range, missing ones unchanged). */
export function cleanEdits(raw: unknown): EclipseEdits {
  const e = (raw ?? {}) as Partial<Record<keyof EclipseEdits, unknown>>;
  return {
    turn: clamp(e.turn, -360, 360, 0),
    tipForward: clamp(e.tipForward, -180, 180, 0),
    simplify: clamp(e.simplify, 0.05, 1, 1),
    textureSize: [0, 512, 1024, 2048, 4096].includes(Number(e.textureSize)) ? Number(e.textureSize) : 0,
    hue: clamp(e.hue, -180, 180, 0),
    saturation: clamp(e.saturation, 0, 2, 1),
    brightness: clamp(e.brightness, 0.3, 2, 1),
  };
}

export const hasEdits = (e: EclipseEdits) => JSON.stringify(e) !== JSON.stringify(NO_EDITS);

export type EclipseFormat = 'stl' | 'obj' | 'fbx' | 'usdz';

export interface EclipseFormatInfo {
  id: EclipseFormat;
  name: string;
  note: string;
  /** The file's ending when downloaded. */
  ext: string;
  mime: string;
}

export const ECLIPSE_FORMATS: readonly EclipseFormatInfo[] = [
  { id: 'stl', name: 'STL for 3D printing', note: 'Solid shape, sized in millimetres, optional stand. No colours.', ext: 'stl', mime: 'model/stl' },
  { id: 'usdz', name: 'USDZ', note: 'Apple’s format: AR on iPhone, Reality Composer, Keynote.', ext: 'usdz', mime: 'model/vnd.usdz+zip' },
  { id: 'fbx', name: 'FBX', note: 'For game engines (Unity, Unreal) and animation programs.', ext: 'fbx', mime: 'application/octet-stream' },
  { id: 'obj', name: 'OBJ (zip)', note: 'Works almost everywhere. The shape, its colours and pictures in one .zip.', ext: 'zip', mime: 'application/zip' },
];

export const findEclipseFormat = (id: unknown) => ECLIPSE_FORMATS.find((f) => f.id === id) ?? null;

export interface EclipsePrintOptions {
  /** How tall the print is, in millimetres. */
  heightMm: number;
  /** Add a round stand under the feet. */
  base: boolean;
  /** Rebuild it as one closed, solid shape (slicers need this). */
  solid: boolean;
}

export const DEFAULT_PRINT: EclipsePrintOptions = { heightMm: 100, base: true, solid: true };

export function cleanPrint(raw: unknown): EclipsePrintOptions {
  const p = (raw ?? {}) as Partial<Record<keyof EclipsePrintOptions, unknown>>;
  return {
    heightMm: Math.round(clamp(p.heightMm, 10, 1000, DEFAULT_PRINT.heightMm)),
    base: p.base === undefined ? DEFAULT_PRINT.base : Boolean(p.base),
    solid: p.solid === undefined ? DEFAULT_PRINT.solid : Boolean(p.solid),
  };
}
