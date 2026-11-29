// features/eclipse/server/figure.ts — turning one picture into a 3D figure with ComfyUI.
//
// It works like a Prism picture (features/prism/server/comfy.ts): UPLOAD the picture, ORDER the recipe,
// WAIT for it, PICK UP the result. The difference is the recipe and what comes back: a .glb
// file (one file holding the shape and its textures) instead of a PNG.
//
// The recipe, figure-workflow.json, is ComfyUI's own "TRELLIS.2 image to model" template,
// converted by ComfyUI itself into the format the app sends, with the Pixal3D half and the
// preview boxes taken out. In order, it:
//   1. cuts the subject out of the picture (BiRefNet, the same model Prism's Remove background uses)
//   2. TRELLIS.2 builds the rough shape, then a finer shape, then the colours
//   3. cleans the shape up (remesh, fewer triangles, smooth), unwraps it so it can hold a texture
//   4. bakes the textures: colour, metal, roughness, bumps (normal map) and soft shadows (occlusion)
//   5. saves it all as one .glb (box 400)
//
// The model files live in ComfyUI's models folders (see docs/eclipse.md).

import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_WORKER, type GpuWorker } from '@/core/queue/gpu-workers';
import type { GpuNeeds } from '@/core/queue/gpu/router';
import { cancel, freeMemory, modelFiles, order, pickUp, ranOutOfMemory, upload, whyItFailed, type ImageInfo, type Workflow } from '@/core/queue/gpu/comfy-client';
import type { EclipseQuality } from '@/features/eclipse/config';

const RECIPE = 'figure-workflow.json';

// The boxes we fill in or read from. The numbers match the recipe file.
const BOX = {
  picture: '122', // LoadImage: your picture
  removeBackground: '248', // ComfySwitchNode: cut the subject out first (true) or use the picture as is
  textureSize: '288', // PrimitiveInt: texture size in pixels
  normalMap: '224', // BakeNormalMapFromMesh: its own size setting
  occlusion: '233', // BakeAmbientOcclusion: its own size setting
  faces: '186', // DecimateMesh: how many triangles to keep
  shapeDetail: '94', // Trellis2UpsampleStage: how finely the shape is worked out (what decides how long it takes)
  seeds: ['3', '18', '23', '12'], // the four KSampler boxes (structure, shape, detail, texture)
  save: '400', // SaveGLB: the finished figure
};

const readRecipe = () =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), 'features', 'eclipse', 'server', RECIPE), 'utf8')) as Workflow;

/**
 * What a figure needs from a machine, for the GPU queue's router. The file names are read out of
 * the recipe's Load boxes, so a machine without TRELLIS.2 is never picked. About 12 GB: the model
 * is 4.9 GB, but baking big textures needs room too. (ComfyUI can spill into RAM on a smaller card.)
 */
export function figureNeeds(): GpuNeeds {
  return { label: 'Eclipse 3D figure', vramGB: 12, files: modelFiles(readRecipe()) };
}

export interface FigureRequest {
  png: Buffer;
  quality: EclipseQuality;
  removeBackground: boolean;
  seed: number;
}

export interface FigureResult {
  glb: Buffer;
  seconds: number;
  machine: string;
  /** The seed that made it (a new one if the first try came out flat). */
  seed: number;
}

/**
 * How big the figure is (width, height, depth), read from the .glb itself: a .glb starts with a
 * JSON description, and the glTF rules make every shape list its smallest and largest corner.
 */
export function glbSize(glb: Buffer): [number, number, number] | null {
  try {
    if (glb.readUInt32LE(0) !== 0x46546c67) return null; // "glTF"
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8')) as {
      meshes?: { primitives: { attributes: { POSITION?: number } }[] }[];
      accessors?: { min?: number[]; max?: number[] }[];
    };
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const mesh of json.meshes ?? []) {
      for (const prim of mesh.primitives) {
        const acc = prim.attributes.POSITION !== undefined ? json.accessors?.[prim.attributes.POSITION] : undefined;
        if (!acc?.min || !acc?.max) continue;
        for (let i = 0; i < 3; i++) {
          lo[i] = Math.min(lo[i], acc.min[i]);
          hi[i] = Math.max(hi[i], acc.max[i]);
        }
      }
    }
    if (!Number.isFinite(lo[0])) return null;
    return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  } catch {
    return null;
  }
}

/**
 * True when TRELLIS.2 made a flat card instead of a figure (it happens now and then, even from a
 * good picture): the thinnest side is under 4% of the longest. Real figures are far deeper than that.
 */
export function isFlat(glb: Buffer): boolean {
  const size = glbSize(glb);
  if (!size) return false;
  return Math.min(...size) < 0.04 * Math.max(...size);
}

export const FLAT_AGAIN =
  'TRELLIS.2 made a flat card instead of a 3D figure, twice. Try again, or use a picture where the character is seen a little from the side.';

// ComfyUI's notes on a ticket. A Save 3D box lists its file under some key (not "images"),
// so we look through every list for the first entry with a file name.
type History = Record<string, {
  status?: { status_str?: string; messages?: [string, { exception_message?: string; node_type?: string }][] };
  outputs?: Record<string, Record<string, unknown>>;
}>;

function fileIn(output: Record<string, unknown> | undefined): ImageInfo | null {
  for (const value of Object.values(output ?? {})) {
    if (!Array.isArray(value)) continue;
    const hit = value.find((v) => v && typeof v === 'object' && typeof (v as ImageInfo).filename === 'string');
    if (hit) {
      const info = hit as Partial<ImageInfo>;
      return { filename: info.filename!, subfolder: info.subfolder ?? '', type: info.type ?? 'output' };
    }
  }
  return null;
}

/**
 * WAIT: ask about the ticket every two seconds until the .glb is saved. A figure takes minutes
 * (much longer the first time, while the models load), so the limit is generous. A few missed
 * answers in a row are allowed: the network can hiccup while the card is busy.
 */
async function waitForFigure(url: string, ticket: string, timeoutSeconds = 30 * 60): Promise<ImageInfo> {
  const giveUpAt = Date.now() + timeoutSeconds * 1000;
  let misses = 0;
  while (Date.now() < giveUpAt) {
    let history: History | null = null;
    try {
      const res = await fetch(`${url}/history/${ticket}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`it answered ${res.status}`);
      history = (await res.json()) as History;
      misses = 0;
    } catch (err) {
      if (++misses >= 5) throw new Error(`ComfyUI didn't answer (is the figure done?): ${(err as Error).message}`);
    }
    const job = history?.[ticket];
    if (job) {
      if (job.status?.status_str === 'error') throw new Error(whyItFailed(job));
      const file = fileIn(job.outputs?.[BOX.save]);
      if (file) return file;
      if (job.status?.status_str === 'success') throw new Error('ComfyUI finished but saved no 3D file.');
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  // We stop waiting, so ComfyUI must stop working on it: left alone it kept the graphics card for a
  // figure nobody was waiting for, and everything asked for afterwards sat behind it.
  await cancel(url, ticket);
  throw new Error(`ComfyUI didn't finish the figure within ${timeoutSeconds / 60} minutes.`);
}

/** Fill in the recipe: your picture (already uploaded), the quality, the background switch and the seed. */
function buildWorkflow(request: FigureRequest, uploadedName: string): Workflow {
  const workflow = readRecipe();
  const { quality } = request;
  workflow[BOX.picture].inputs.image = uploadedName;
  workflow[BOX.removeBackground].inputs.switch = request.removeBackground;
  workflow[BOX.textureSize].inputs.value = quality.textureSize;
  workflow[BOX.normalMap].inputs.resolution = Math.min(2048, quality.textureSize);
  workflow[BOX.occlusion].inputs.resolution = Math.min(1024, quality.textureSize);
  workflow[BOX.faces].inputs.target_face_count = quality.faces;
  workflow[BOX.shapeDetail].inputs.target_resolution = quality.shapeDetail;
  // One seed for the whole figure; each sampler gets its own number from it, like the template.
  BOX.seeds.forEach((box, i) => {
    workflow[box].inputs.seed = (request.seed + i) % 2 ** 32;
  });
  return workflow;
}

/** Make one figure, on the machine the GPU queue picked. */
export async function makeFigure(request: FigureRequest, worker: GpuWorker = LOCAL_WORKER): Promise<FigureResult> {
  const { url } = worker;
  const started = Date.now();
  const make = async (seed: number) => {
    const workflow = buildWorkflow({ ...request, seed }, await upload(url, request.png));
    const ticket = await order(url, workflow);
    // .glb files with 4K textures can be tens of MB, so the download gets plenty of time.
    return pickUp(url, await waitForFigure(url, ticket), 300_000);
  };

  const attempt = async (seed: number) => {
    try {
      return await make(seed);
    } catch (err) {
      if (!ranOutOfMemory(err)) throw err;
      // The same recovery as Prism: let ComfyUI drop what it's holding, then try once more.
      console.warn('ComfyUI ran out of memory making a 3D figure; freeing its memory and trying once more.');
      await freeMemory(url);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return make(seed);
    }
  };

  let seed = request.seed;
  let glb = await attempt(seed);
  // A flat card instead of a figure: try once more with a different seed before giving up.
  if (isFlat(glb)) {
    console.warn(`Eclipse: the figure came out flat (seed ${seed}); trying again with a new seed.`);
    seed = (seed + 7919 * 1000) % 2 ** 31;
    glb = await attempt(seed);
    if (isFlat(glb)) throw new Error(FLAT_AGAIN);
  }
  return { glb, seconds: (Date.now() - started) / 1000, machine: worker.name, seed };
}
