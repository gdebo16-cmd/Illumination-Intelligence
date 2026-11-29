// features/eclipse/server/quick-look.ts - a quick picture of a figure, drawn here, without Blender.
//
// Blender's preview traces light rays on the processor and takes minutes. To see whether a figure
// came out right (is it upright? is the back there? did the colours land?) a plain drawing is
// enough, and that can be made from the .glb file directly in about a second:
//
//   1. read the file. A .glb is a short description (JSON) followed by long lists of numbers: the
//      corner points, which three corners make each triangle, where each corner sits on the texture
//      picture, and the texture picture itself;
//   2. for each of four views, turn the points, flatten them onto a grid of pixels, and for every
//      pixel keep the colour of the triangle nearest the viewer (a "depth buffer" remembers how
//      near the nearest one so far was);
//   3. shade each triangle by how much it faces a light up and to the left, so the shape reads;
//   4. shrink the four drawings (which smooths the jagged edges) and put them on one sheet.
//
// It reads the plain .glb files that ComfyUI and Blender write. A file packed with Draco or
// meshopt is refused with a clear message. This file imports nothing from the app, so it can be
// tried by itself with `node`.

import sharp from 'sharp';

/** What the file says about the figure, read on the way. */
export interface FigureFacts {
  triangles: number;
  points: number;
  /** How many separate pieces (mesh parts) the file holds. */
  parts: number;
  /** Width, height and depth, in the file's own units (a figure from Eclipse is about 1 tall). */
  size: [number, number, number];
  /** The longer side of its colour texture, in pixels. Null when it has none. */
  texture: number | null;
}

/** The four views on the sheet, in reading order. `turn` spins the figure, `tilt` looks down on it (degrees). */
export const LOOK_VIEWS = [
  { name: 'three-quarter view', turn: -35, tilt: 18 },
  { name: 'front', turn: 0, tilt: 0 },
  { name: 'its left side', turn: -90, tilt: 0 },
  { name: 'back', turn: 180, tilt: 0 },
] as const;

const TILE = 512; // one view on the finished sheet, in pixels
const DRAWN = TILE * 2; // each view is drawn twice as big, then shrunk: that smooths the edges
const BACKGROUND = [44, 46, 54];
const BARE = [176, 178, 186]; // a figure with no colours of its own is drawn in this grey
// Where the light comes from, as seen by the viewer: up, a little left, and towards the figure.
const LIGHT = normalize([-0.45, 0.6, 0.66]);
const SHADOW = 0.42; // how bright a triangle facing away from the light still is (1 = no shading at all)

function normalize(v: number[]): number[] {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

// ------------------------------------------------------------------ reading the file

interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number; material?: number }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }[];
  bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  materials?: { pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number } } }[];
  textures?: { source?: number }[];
  images?: { bufferView?: number }[];
  extensionsRequired?: string[];
}

const PARTS_OF: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
// How the file can store one number: its code, how many bytes, how to read it, and what to divide by when it stands for 0..1.
const NUMBERS: Record<number, { bytes: number; read: (view: DataView, at: number) => number; full: number }> = {
  5121: { bytes: 1, read: (v, at) => v.getUint8(at), full: 255 },
  5123: { bytes: 2, read: (v, at) => v.getUint16(at, true), full: 65535 },
  5125: { bytes: 4, read: (v, at) => v.getUint32(at, true), full: 1 },
  5126: { bytes: 4, read: (v, at) => v.getFloat32(at, true), full: 1 },
};

/** Split a .glb into its description and its block of numbers. */
function openGlb(glb: Buffer): { gltf: Gltf; bin: Buffer } {
  if (glb.length < 20 || glb.toString('latin1', 0, 4) !== 'glTF') throw new Error('That file is not a .glb figure.');
  let gltf: Gltf | null = null;
  let bin: Buffer | null = null;
  for (let at = 12; at + 8 <= glb.length; ) {
    const length = glb.readUInt32LE(at);
    const kind = glb.toString('latin1', at + 4, at + 8);
    const body = glb.subarray(at + 8, at + 8 + length);
    if (kind === 'JSON') gltf = JSON.parse(body.toString('utf8')) as Gltf;
    else if (kind.startsWith('BIN')) bin = body;
    at += 8 + length;
  }
  if (!gltf || !bin) throw new Error('That .glb file is incomplete.');
  const packed = (gltf.extensionsRequired ?? []).find((name) => /draco|meshopt/i.test(name));
  if (packed) throw new Error('This figure’s file is packed in a way the quick look cannot read. Use blender_run with script "render_preview" instead.');
  return { gltf, bin };
}

/** One of the file's lists of numbers (an "accessor"), as plain numbers. Values that stand for 0..1 are scaled to it. */
function readList(gltf: Gltf, bin: Buffer, index: number): { data: Float32Array | Uint32Array; parts: number } {
  const accessor = gltf.accessors?.[index];
  const view = accessor && gltf.bufferViews?.[accessor.bufferView ?? -1];
  const number = accessor && NUMBERS[accessor.componentType];
  const parts = accessor ? PARTS_OF[accessor.type] : 0;
  if (!accessor || !view || !number || !parts) throw new Error('This figure’s file has a list the quick look cannot read.');
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const step = view.byteStride || number.bytes * parts;
  const whole = accessor.componentType !== 5126;
  const data = whole && !accessor.normalized ? new Uint32Array(accessor.count * parts) : new Float32Array(accessor.count * parts);
  const bytes = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const divide = accessor.normalized ? number.full : 1;
  for (let i = 0; i < accessor.count; i++) {
    for (let p = 0; p < parts; p++) data[i * parts + p] = number.read(bytes, start + i * step + p * number.bytes) / divide;
  }
  return { data, parts };
}

// Where a part of the figure sits is written as a 4×4 table of numbers (a "matrix"), column by column.
type Matrix = number[];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Array<number>(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      out[column * 4 + row] = a[row] * b[column * 4] + a[4 + row] * b[column * 4 + 1] + a[8 + row] * b[column * 4 + 2] + a[12 + row] * b[column * 4 + 3];
    }
  }
  return out;
}
/** A node's own placement: either a ready table, or a move, a turn (a quaternion) and a stretch. */
function placement(node: NonNullable<Gltf['nodes']>[number]): Matrix {
  if (node.matrix?.length === 16) return node.matrix;
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

/** One piece of the figure, ready to draw: its points where they really sit, its triangles, and its colours. */
interface Piece {
  points: Float32Array; // x, y, z for each point
  corners: Uint32Array | null; // three point numbers for each triangle; null = the points come in threes already
  triangles: number;
  uv: Float32Array | null; // where each point sits on the texture, 0..1 across and down
  colors: { data: Float32Array | Uint32Array; parts: number } | null; // a colour painted on each point
  tint: number[]; // the material's own colour, multiplied in
  texture: { data: Buffer; width: number; height: number } | null;
}

async function readPieces(gltf: Gltf, bin: Buffer): Promise<{ pieces: Piece[]; textureSide: number | null }> {
  const pieces: Piece[] = [];
  const textures = new Map<number, Piece['texture']>();
  let textureSide: number | null = null;

  const loadTexture = async (index: number): Promise<Piece['texture']> => {
    if (textures.has(index)) return textures.get(index)!;
    const view = gltf.bufferViews?.[gltf.images?.[gltf.textures?.[index]?.source ?? -1]?.bufferView ?? -1];
    let texture: Piece['texture'] = null;
    if (view) {
      try {
        const file = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
        const meta = await sharp(file).metadata();
        textureSide = Math.max(textureSide ?? 0, meta.width ?? 0, meta.height ?? 0);
        // A 1024 copy is plenty for a 512 drawing, and much quicker to look colours up in.
        const { data, info } = await sharp(file).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        texture = { data, width: info.width, height: info.height };
      } catch {
        texture = null; // a texture that cannot be read: draw the shape in grey rather than nothing
      }
    }
    textures.set(index, texture);
    return texture;
  };

  const visit = async (index: number, parent: Matrix, depth: number): Promise<void> => {
    const node = gltf.nodes?.[index];
    if (!node || depth > 32) return;
    const here = multiply(parent, placement(node));
    for (const part of gltf.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
      if ((part.mode ?? 4) !== 4 || part.attributes.POSITION === undefined) continue; // only plain triangles
      const local = readList(gltf, bin, part.attributes.POSITION).data;
      const points = new Float32Array(local.length);
      for (let i = 0; i < local.length; i += 3) {
        const x = local[i], y = local[i + 1], z = local[i + 2];
        points[i] = here[0] * x + here[4] * y + here[8] * z + here[12];
        points[i + 1] = here[1] * x + here[5] * y + here[9] * z + here[13];
        points[i + 2] = here[2] * x + here[6] * y + here[10] * z + here[14];
      }
      const corners = part.indices === undefined ? null : (readList(gltf, bin, part.indices).data as Uint32Array);
      const material = gltf.materials?.[part.material ?? -1]?.pbrMetallicRoughness;
      const uvList = part.attributes.TEXCOORD_0 === undefined ? null : readList(gltf, bin, part.attributes.TEXCOORD_0);
      const texture = material?.baseColorTexture && uvList ? await loadTexture(material.baseColorTexture.index) : null;
      pieces.push({
        points,
        corners,
        triangles: Math.floor((corners ? corners.length : points.length / 3) / 3),
        uv: texture && uvList ? (uvList.data as Float32Array) : null,
        colors: part.attributes.COLOR_0 === undefined ? null : readList(gltf, bin, part.attributes.COLOR_0),
        tint: material?.baseColorFactor?.slice(0, 3) ?? [1, 1, 1],
        texture,
      });
    }
    for (const child of node.children ?? []) await visit(child, here, depth + 1);
  };

  // Start from the scene's top nodes; a file without a scene starts from every node nothing else holds.
  const held = new Set((gltf.nodes ?? []).flatMap((n) => n.children ?? []));
  const roots = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? (gltf.nodes ?? []).map((_, i) => i).filter((i) => !held.has(i));
  for (const root of roots) await visit(root, IDENTITY, 0);
  return { pieces, textureSide };
}

// ------------------------------------------------------------------ drawing

/** Draw every piece from one side, into a DRAWN × DRAWN picture (three bytes a pixel). */
function drawView(pieces: Piece[], middle: number[], view: { turn: number; tilt: number }): Buffer {
  const turn = (view.turn * Math.PI) / 180;
  const tilt = (view.tilt * Math.PI) / 180;
  const [ct, st, cp, sp] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)];

  // Turn every point to how the viewer sees it: x to the right, y up, z towards the viewer.
  const seen = pieces.map((piece) => {
    const out = new Float32Array(piece.points.length);
    for (let i = 0; i < out.length; i += 3) {
      const x = piece.points[i] - middle[0], y = piece.points[i + 1] - middle[1], z = piece.points[i + 2] - middle[2];
      const sx = ct * x + st * z; // spun around the upright axis
      const sz = -st * x + ct * z;
      out[i] = sx;
      out[i + 1] = cp * y - sp * sz; // then tipped towards the viewer
      out[i + 2] = sp * y + cp * sz;
    }
    return out;
  });

  // Fit what the viewer sees into the picture, with a margin.
  let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
  for (const points of seen) {
    for (let i = 0; i < points.length; i += 3) {
      if (points[i] < left) left = points[i];
      if (points[i] > right) right = points[i];
      if (points[i + 1] < bottom) bottom = points[i + 1];
      if (points[i + 1] > top) top = points[i + 1];
    }
  }
  const zoom = (DRAWN * 0.88) / Math.max(right - left, top - bottom, 1e-9);
  const midX = (left + right) / 2, midY = (bottom + top) / 2;

  const picture = Buffer.alloc(DRAWN * DRAWN * 3);
  for (let i = 0; i < picture.length; i += 3) {
    picture[i] = BACKGROUND[0];
    picture[i + 1] = BACKGROUND[1];
    picture[i + 2] = BACKGROUND[2];
  }
  const nearest = new Float32Array(DRAWN * DRAWN).fill(-Infinity);

  pieces.forEach((piece, n) => {
    const points = seen[n];
    const { corners, uv, colors, texture, tint } = piece;
    for (let t = 0; t < piece.triangles; t++) {
      const a = corners ? corners[t * 3] : t * 3, b = corners ? corners[t * 3 + 1] : t * 3 + 1, c = corners ? corners[t * 3 + 2] : t * 3 + 2;
      // The three corners on the pixel grid (y counts downwards there).
      const ax = (points[a * 3] - midX) * zoom + DRAWN / 2, ay = DRAWN / 2 - (points[a * 3 + 1] - midY) * zoom, az = points[a * 3 + 2];
      const bx = (points[b * 3] - midX) * zoom + DRAWN / 2, by = DRAWN / 2 - (points[b * 3 + 1] - midY) * zoom, bz = points[b * 3 + 2];
      const cx = (points[c * 3] - midX) * zoom + DRAWN / 2, cy = DRAWN / 2 - (points[c * 3 + 1] - midY) * zoom, cz = points[c * 3 + 2];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0 || Number.isNaN(area)) continue; // seen exactly edge-on: nothing to draw

      // Which way the triangle faces, from two of its edges. Both faces are drawn, so a triangle
      // turned away is lit as if it faced the viewer.
      const ux = points[b * 3] - points[a * 3], uy = points[b * 3 + 1] - points[a * 3 + 1], uz = bz - az;
      const vx = points[c * 3] - points[a * 3], vy = points[c * 3 + 1] - points[a * 3 + 1], vz = cz - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const length = Math.hypot(nx, ny, nz) || 1;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const facing = Math.max(0, (nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]) / length);
      const light = SHADOW + (1 - SHADOW) * facing;

      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(DRAWN - 1, Math.ceil(Math.max(ax, bx, cx)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(DRAWN - 1, Math.ceil(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          // How much of each corner this pixel's middle is: all three between 0 and 1 means it is inside.
          const px = x + 0.5, py = y + 0.5;
          const wa = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
          const wb = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const z = wa * az + wb * bz + wc * cz;
          const at = y * DRAWN + x;
          if (z <= nearest[at]) continue; // something nearer is already drawn here
          nearest[at] = z;

          let r = BARE[0], g = BARE[1], bl = BARE[2];
          if (texture && uv) {
            // The same mix of the three corners says where on the texture picture to look.
            const u = wa * uv[a * 2] + wb * uv[b * 2] + wc * uv[c * 2];
            const v = wa * uv[a * 2 + 1] + wb * uv[b * 2 + 1] + wc * uv[c * 2 + 1];
            const tx = Math.min(texture.width - 1, Math.max(0, Math.floor((u - Math.floor(u)) * texture.width)));
            const ty = Math.min(texture.height - 1, Math.max(0, Math.floor((v - Math.floor(v)) * texture.height)));
            const from = (ty * texture.width + tx) * 3;
            r = texture.data[from]; g = texture.data[from + 1]; bl = texture.data[from + 2];
          } else if (colors) {
            const k = colors.parts, d = colors.data;
            r = 255 * (wa * d[a * k] + wb * d[b * k] + wc * d[c * k]);
            g = 255 * (wa * d[a * k + 1] + wb * d[b * k + 1] + wc * d[c * k + 1]);
            bl = 255 * (wa * d[a * k + 2] + wb * d[b * k + 2] + wc * d[c * k + 2]);
          }
          picture[at * 3] = Math.min(255, r * tint[0] * light);
          picture[at * 3 + 1] = Math.min(255, g * tint[1] * light);
          picture[at * 3 + 2] = Math.min(255, bl * tint[2] * light);
        }
      }
    }
  });
  return picture;
}

/**
 * Draw a figure's .glb as one picture with four views (LOOK_VIEWS, in reading order: two on top,
 * two below), and say what the file holds.
 */
export async function drawFigure(glb: Buffer): Promise<{ png: Buffer; facts: FigureFacts }> {
  const { gltf, bin } = openGlb(glb);
  const { pieces, textureSide } = await readPieces(gltf, bin);
  if (!pieces.length || !pieces.some((p) => p.triangles)) throw new Error('This figure’s file holds no shape to draw.');

  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const piece of pieces) {
    for (let i = 0; i < piece.points.length; i++) {
      const value = piece.points[i];
      if (value < low[i % 3]) low[i % 3] = value;
      if (value > high[i % 3]) high[i % 3] = value;
    }
  }
  const middle = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2];

  const tiles: { input: Buffer; left: number; top: number }[] = [];
  for (const [i, view] of LOOK_VIEWS.entries()) {
    const drawn = drawView(pieces, middle, view);
    tiles.push({
      input: await sharp(drawn, { raw: { width: DRAWN, height: DRAWN, channels: 3 } }).resize(TILE, TILE).png().toBuffer(),
      left: (i % 2) * TILE,
      top: Math.floor(i / 2) * TILE,
    });
    // Let the server answer other requests between views: drawing keeps the processor busy.
    await new Promise((resolve) => setImmediate(resolve));
  }
  const [r, g, b] = BACKGROUND;
  const png = await sharp({ create: { width: TILE * 2, height: TILE * 2, channels: 3, background: { r, g, b } } }).composite(tiles).png().toBuffer();

  return {
    png,
    facts: {
      triangles: pieces.reduce((sum, p) => sum + p.triangles, 0),
      points: pieces.reduce((sum, p) => sum + p.points.length / 3, 0),
      parts: pieces.length,
      size: [high[0] - low[0], high[1] - low[1], high[2] - low[2]],
      texture: textureSide,
    },
  };
}
