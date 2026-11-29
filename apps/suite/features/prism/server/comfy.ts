// features/prism/server/comfy.ts — Prism's connection to ComfyUI.
//
// This does exactly what clicking "Run" on the ComfyUI page does, in three steps
// (plus a step 0 when editing a picture: UPLOAD it to ComfyUI first):
//   1. ORDER:    send the workflow (with our prompt and seed filled in) → get a ticket number back
//   2. WAIT:     keep asking "is ticket X ready?" until ComfyUI says yes (or reports an error)
//   3. PICK UP:  download the finished picture
//
// ComfyUI must be running (run_nvidia_gpu.bat). There can be more than one: every machine in
// core/queue/gpu-workers.ts runs its own copy. So each step below takes `url`, the address of the
// ComfyUI the GPU queue picked for this job (core/queue/queue.ts and core/queue/gpu/router.ts decide).
// The finished picture always comes back over the network (step 3), so it doesn't matter
// which machine painted it: it's saved on this one, the same as always.

import fs from 'node:fs';
import path from 'node:path';
import { applyStyle, styleLora } from '../config/styles.ts';
import { PRISM_MODELS, findPrismModel, isCloudPainting, type LocalPrismModelId, type PrismModelId } from '../config/models.ts';
import { GPU_WORKERS, LOCAL_WORKER, type GpuWorker } from '../../../core/queue/gpu-workers.ts';
import { LOADERS, checkWorkers } from '../../../core/queue/gpu/health.ts';
import type { GpuNeeds } from '../../../core/queue/gpu/router.ts';
import { closeProgramOnPort, comfyState, startComfy } from '../../../core/queue/gpu/restart.ts';
import { customStyles } from './lora/registry.ts';
import { runningLoraJob } from './lora/running.ts';

// Which numbered box in a recipe holds each setting we change. Every recipe uses the same
// number for the same job, so this one list works for all the models.
// (Open klein-workflow.json to see them: "4" is the prompt box, "7" the seed, and so on.)
const BOX = {
  prompt: '4', // CLIPTextEncode: what you want in the picture
  negative: '5', // CLIPTextEncode: what you don't want (no effect with the distilled models)
  canvas: '6', // EmptyFlux2LatentImage: the blank canvas size
  seed: '7', // the random starting point: RandomNoise (FLUX.2) or KSampler (FLUX.3)
  schedule: '9', // Flux2Scheduler (FLUX.2 only): steps, and the size again
  save: '13', // SaveImage: where ComfyUI saves the result
  picture: '14', // LoadImage (edit recipes only): the picture to edit
  // FLUX.3 only: the prompt expander (boxes 20–25 in its recipes)
  typed: '21', // PrimitiveStringMultiline: your prompt, as you typed it
  expander: '24', // ComfySwitchNode: the expander's on/off switch
  told: '25', // PreviewAny: the prompt the painter ends up with (expanded or not)
  // Not in any recipe file: added by addLora() when the art style has a LoRA.
  model: '1', // UNETLoader: the painting model itself
  lora: '40', // LoraLoaderModelOnly: the model with the style's LoRA on top
};

/**
 * Put a style's LoRA on top of the painting model: add a box that loads it, then point every
 * box that used the plain model (box 1) at the new box instead.
 */
function addLora(workflow: Workflow, lora: { file: string; strength: number }): void {
  for (const box of Object.values(workflow)) {
    for (const [setting, value] of Object.entries(box.inputs)) {
      if (Array.isArray(value) && value[0] === BOX.model && value[1] === 0) box.inputs[setting] = [BOX.lora, 0];
    }
  }
  workflow[BOX.lora] = {
    class_type: 'LoraLoaderModelOnly',
    inputs: { model: [BOX.model, 0], lora_name: lora.file, strength_model: lora.strength },
  };
}

// What Prism needs to know about one model's recipes.
interface ModelRecipes {
  /** The recipe for making a picture from words. */
  create: string;
  /** The recipe for editing a picture (the create recipe plus boxes that load and attach yours). */
  edit: string;
  /** Where your prompt goes: the box, and the setting's name inside it. */
  prompt: [box: string, setting: string];
  /** The box that holds the seed (BOX.seed unless the recipe says otherwise) and what the seed is called inside it. */
  seedBox?: string;
  seedSetting: string;
  /** Which boxes need the width and height when making a picture from words. */
  sizeBoxes: string[];
  /** True when the recipes have prompt-expander boxes (BOX.expander and BOX.told). */
  expander: boolean;
  /**
   * Qwen and Precision write the expanded prompt with a language model in boxes of their own
   * (the bake-off recipes). When the expander is switched off, `drop` those boxes and wire
   * `promptBox`'s setting straight to box 21 (your prompt as typed).
   */
  enhancer?: { promptBox: string; setting: string; drop: string[] };
  /** Boxes that take the picture's width and height when editing (the recipe doesn't measure it itself). */
  editSizeBoxes?: string[];
  /** Paint at this size on the long side, keeping the shape asked for (Precision works at 2048). */
  longSide?: number;
  /** Runs in the separate newer ComfyUI (SEPARATE_COMFY), not the main one. */
  separate?: boolean;
}

// The recipe files, two for each model in features/prism/config/models.ts.
// To add a model: add it to features/prism/config/models.ts, put its two recipes in features/prism/server, and add
// an entry here. (Cloud Painting has no recipe file: features/prism/server/cloud.ts writes its own.)
const RECIPES: Record<LocalPrismModelId, ModelRecipes> = {
  'flux2-klein': {
    create: 'klein-workflow.json',
    edit: 'klein-edit-workflow.json',
    prompt: [BOX.prompt, 'text'],
    seedSetting: 'noise_seed',
    sizeBoxes: [BOX.canvas, BOX.schedule],
    expander: false,
  },
  // Qwen-Image 2.1, the bake-off recipes: 25 steps, CFG 1, euler / simple. Boxes 20-25 are its
  // prompt enhancer (pe_t2i for pictures, pe_i2i for edits).
  'qwen-image': {
    create: 'qwen-workflow.json',
    edit: 'qwen-edit-workflow.json',
    prompt: [BOX.typed, 'value'],
    seedBox: '8',
    seedSetting: 'seed',
    sizeBoxes: [BOX.canvas],
    expander: false,
    enhancer: { promptBox: '10', setting: 'prompt', drop: ['20', '22', '23', '25'] },
  },
  // MiniMax H3 Image, the bake-off recipes: 6 steps, CFG 1, 2048 px. It only runs on ComfyUI 0.46.
  'minimax-h3': {
    create: 'minimax-workflow.json',
    edit: 'minimax-edit-workflow.json',
    prompt: [BOX.typed, 'value'],
    seedBox: '8',
    seedSetting: 'seed',
    sizeBoxes: ['10'],
    editSizeBoxes: ['10', '15'],
    longSide: 2048,
    expander: false,
    enhancer: { promptBox: '10', setting: 'prompt', drop: ['20', '22', '23', '24', '25', '26'] },
    separate: true,
  },
};

// The model to paint with here. Cloud Painting never comes this way: only the Prism page can ask
// for it (app/api/prism/generate), and that goes to features/prism/server/cloud.ts.
function localModel(id: unknown): LocalPrismModelId {
  const model = findPrismModel(id).id;
  if (isCloudPainting(model)) throw new Error('Cloud Painting isn’t painted on this computer.');
  return model;
}

const readRecipe = (file: string) =>
  JSON.parse(fs.readFileSync(path.join(process.cwd(), 'features', 'prism', 'server', file), 'utf8')) as Workflow;

export interface ImageRequest {
  prompt: string;
  /** Which model paints it: an id from features/prism/config/models.ts. Leave it out for the default. */
  model?: string;
  /** An art style id from features/prism/config/styles.ts, e.g. 'watercolor'. Leave it out for none. */
  style?: string;
  /**
   * Let the model's prompt expander rewrite your prompt into a long, detailed one first.
   * Only FLUX.3 has one. Leave it out for on; pass false to send your prompt exactly as typed.
   */
  expand?: boolean;
  /** Same seed + same prompt = same picture. Leave it out for a random one. */
  seed?: number;
  width?: number;
  height?: number;
  /**
   * Edit this picture instead of starting from scratch. The prompt is then an instruction
   * ("make it nighttime"). Prepare it with prepareSource() in features/prism/server/source.ts first;
   * the result has the same size as the picture.
   */
  source?: { png: Buffer; width: number; height: number };
}

export interface ImageResult {
  /** The PNG file itself. */
  image: Buffer;
  /** The seed that was used, so the same picture can be made again. */
  seed: number;
  width: number;
  height: number;
  /** How long ComfyUI took, in seconds. */
  seconds: number;
  /** The model that painted it (an id from features/prism/config/models.ts). */
  model: PrismModelId;
  /** What the prompt expander turned your prompt into. null when it wasn't used. */
  expandedPrompt: string | null;
  /** The machine that painted it, e.g. "Alienware". */
  machine: string;
}

// The steps shared with Eclipse live in core (core/queue/gpu/comfy-client.ts). They are passed on from
// here so Prism's own files keep one place to import from.
import { askSafely, freeMemory, modelFiles, order, pickUp, ranOutOfMemory, upload, waitFor, type History, type Workflow } from '../../../core/queue/gpu/comfy-client.ts';
export { freeMemory, modelFiles, order, pickUp, ranOutOfMemory, upload, waitFor, type ImageInfo, type Workflow } from '../../../core/queue/gpu/comfy-client.ts';

// The model needs sizes in steps of 16 pixels, between 256 and 2048.
const fitSize = (n: number) => Math.min(2048, Math.max(256, Math.round(n / 16) * 16));

/** The same shape as width x height, scaled so the long side is `longSide` (steps of 16 pixels). */
function fitLongSide(width: number, height: number, longSide: number): [number, number] {
  const k = longSide / Math.max(width, height);
  return [fitSize(width * k), fitSize(height * k)];
}

/**
 * Load the chosen model's recipe and write our prompt, seed and size into the right boxes.
 * `uploadedName` is the picture's name in ComfyUI (from upload()), when editing.
 */
function buildWorkflow(
  request: ImageRequest,
  uploadedName?: string,
): { workflow: Workflow; seed: number; width: number; height: number; model: PrismModelId; expanding: boolean } {
  const model = localModel(request.model);
  const recipe = RECIPES[model];
  const editing = Boolean(request.source && uploadedName);
  const workflow = readRecipe(editing ? recipe.edit : recipe.create);
  const seed = request.seed ?? Math.floor(Math.random() * 2 ** 32);
  const [promptBox, promptSetting] = recipe.prompt;
  workflow[promptBox].inputs[promptSetting] = applyStyle(request.prompt, request.style, customStyles());
  workflow[recipe.seedBox ?? BOX.seed].inputs[recipe.seedSetting] = seed;
  // An art style can bring a LoRA, when it has one made for this model (features/prism/config/styles.ts).
  const lora = styleLora(request.style, model, customStyles());
  if (lora) addLora(workflow, lora);
  // The prompt expander is on unless you ask for your prompt exactly as typed.
  const expanding = Boolean(recipe.expander || recipe.enhancer) && request.expand !== false;
  if (recipe.expander) workflow[BOX.expander].inputs.switch = expanding;
  if (recipe.enhancer && !expanding) {
    for (const box of recipe.enhancer.drop) delete workflow[box];
    workflow[recipe.enhancer.promptBox].inputs[recipe.enhancer.setting] = [BOX.typed, 0];
  }

  if (editing) {
    // The edit recipe measures the picture itself, so the size boxes are already wired up.
    workflow[BOX.picture].inputs.image = uploadedName;
    workflow[BOX.save].inputs.filename_prefix = 'Prism/prism-edit';
    let { width: editW, height: editH } = request.source!;
    if (recipe.longSide) {
      [editW, editH] = fitLongSide(editW, editH, recipe.longSide);
      for (const box of recipe.editSizeBoxes ?? []) {
        workflow[box].inputs.width = editW;
        workflow[box].inputs.height = editH;
      }
    }
    return { workflow, seed, width: editW, height: editH, model, expanding };
  }

  let width = fitSize(request.width ?? 1024);
  let height = fitSize(request.height ?? 1024);
  if (recipe.longSide) [width, height] = fitLongSide(width, height, recipe.longSide);
  if (workflow[BOX.negative]) workflow[BOX.negative].inputs.text = '';
  // The size goes in the blank canvas box (and, for FLUX.2, the step schedule box too).
  for (const box of recipe.sizeBoxes) {
    workflow[box].inputs.width = width;
    workflow[box].inputs.height = height;
  }
  workflow[BOX.save].inputs.filename_prefix = 'Prism/prism';

  return { workflow, seed, width, height, model, expanding };
}

/**
 * What a picture job needs from a machine, for the GPU queue's router: the model's files and
 * about how much graphics memory it takes (vramGB in features/prism/config/models.ts).
 */
export function imageNeeds(request: ImageRequest): GpuNeeds {
  const model = findPrismModel(request.model);
  const recipe = RECIPES[localModel(model.id)];
  const lora = styleLora(request.style, model.id, customStyles());
  return {
    label: `${model.name} ${request.source ? 'edit' : 'picture'}`,
    vramGB: model.vramGB,
    // The machine also needs the style's LoRA file, when the style has one for this model.
    files: [...modelFiles(readRecipe(request.source ? recipe.edit : recipe.create)), ...(lora ? [lora.file] : [])],
  };
}

export interface ModelStatus {
  id: PrismModelId;
  name: string;
  note: string;
  /** True when the model has a prompt expander (see features/prism/config/models.ts). */
  expands: boolean;
  /** True when at least one machine's ComfyUI has every file the model's recipes ask for. */
  ready: boolean;
  /** The files that still need downloading (onto the machine that's closest to having them all). */
  missing: string[];
  /** The machines that can paint with it right now, e.g. ["Raider", "Alienware"]. */
  machines: string[];
  /**
   * For a model that isn't ready: the machines whose ComfyUI isn't answering. One of them may well
   * have the files, so the page says "ComfyUI on Raider isn't answering", not "not downloaded".
   */
  offline: string[];
}

/**
 * Every model in features/prism/config/models.ts, and whether any machine's ComfyUI has its files yet.
 * The file names are read out of the recipes themselves, so there's no second list to keep up
 * to date. Throws when ComfyUI isn't running anywhere.
 */
export async function listModels(): Promise<ModelStatus[]> {
  const all = await checkWorkers(GPU_WORKERS);
  const online = all.filter((s) => s.online);
  if (!online.length) throw new Error('ComfyUI isn’t running on any machine.');
  const notAnswering = all.filter((s) => !s.online).map((s) => s.worker.name);

  // (The models route adds Cloud Painting: it has no files to look for.)
  return PRISM_MODELS.filter((model) => !isCloudPainting(model.id)).map((model) => {
    const recipe = RECIPES[localModel(model.id)];
    const files = [...new Set([...modelFiles(readRecipe(recipe.create)), ...modelFiles(readRecipe(recipe.edit))])];
    // What each machine is missing. The model is ready on the machines missing nothing.
    const missingOn = online.map((s) => ({ name: s.worker.name, missing: files.filter((f) => !s.files.has(f)) }));
    const machines = missingOn.filter((m) => m.missing.length === 0).map((m) => m.name);
    const closest = [...missingOn].sort((a, b) => a.missing.length - b.missing.length)[0];
    return { ...model, ready: machines.length > 0, missing: machines.length ? [] : closest.missing, machines, offline: machines.length ? [] : notAnswering };
  });
}

/**
 * All the steps together: describe (or hand over) a picture, get the PNG back.
 * `worker` is the machine to paint on; the GPU queue passes the one it picked. Leave it out
 * (as scripts/try-prism.mjs does) to use this machine.
 */
export async function generateImage(request: ImageRequest, worker: GpuWorker = LOCAL_WORKER): Promise<ImageResult> {
  // Precision (MiniMax H3) only runs on the newer ComfyUI in its own folder. The two together don't
  // fit in RAM, so the main one lets go of its models first, and this one lets go when it's done.
  const job = runningLoraJob();
  if (job) {
    throw new Error(`The LoRA Maker is ${job.kind === 'train' ? 'training' : 'captioning'} “${job.project}”, which uses the whole graphics card. Prism is paused until it finishes (or you stop it on the LoRA Maker page).`);
  }
  const separate = RECIPES[localModel(request.model)].separate === true;
  if (separate && !worker.local) throw new Error('Precision only paints on the Raider.');
  const url = separate ? SEPARATE_COMFY.url : worker.url;
  if (separate) {
    await freeMemory(worker.url).catch(() => undefined);
    await startSeparateComfy();
  }
  try {
    return await paintPicture(request, worker, url);
  } finally {
    if (separate) await freeMemory(url).catch(() => undefined);
  }
}

// The newer ComfyUI (0.46) that Precision needs, in its own folder, sharing the main models folder.
const SEPARATE_COMFY = {
  url: process.env.SEPARATE_COMFY_URL ?? 'http://127.0.0.1:8189',
  dir: process.env.SEPARATE_COMFY_DIR ?? 'C:\\Users\\gdebo\\AI\\ComfyUI_test',
};

/**
 * Make sure the newer ComfyUI is running: start it (it keeps running on its own) if it isn't. One that
 * is running but has lost the graphics card keeps answering every question with an error ("CUDA
 * error: unknown error", seen 2026-11-29 after a day of running); only starting it again cures that,
 * so it is closed first.
 */
async function startSeparateComfy(): Promise<void> {
  const state = await comfyState(SEPARATE_COMFY.url);
  if (state === 'ok') return;
  const port = new URL(SEPARATE_COMFY.url).port || '8189';
  if (state === 'broken') {
    console.warn(`The second ComfyUI (port ${port}) is running but has lost the graphics card; closing it to start it again.`);
    await closeProgramOnPort(port);
    // A moment for Windows to let go of the port and the log file.
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  if (!fs.existsSync(path.join(SEPARATE_COMFY.dir, 'python_embeded', 'python.exe'))) {
    throw new Error(`Precision needs the second ComfyUI (version 0.46), and it isn’t in ${SEPARATE_COMFY.dir}. Without it only Qwen and Quicksketch can paint.`);
  }
  console.warn(`Starting the second ComfyUI on port ${port} for Precision.`);
  await startComfy(SEPARATE_COMFY.dir, port, 'prism-start.log');
}

async function paintPicture(request: ImageRequest, worker: GpuWorker, url: string): Promise<ImageResult> {
  const started = Date.now();
  const uploadedName = request.source ? await upload(url, request.source.png) : undefined;
  const { workflow, seed, width, height, model, expanding } = buildWorkflow(request, uploadedName);
  const paint = async () => {
    const ticket = await order(url, workflow);
    const image = await pickUp(url, await waitFor(url, ticket, BOX.save));
    // With the expander on, also fetch what it wrote, to show under the picture.
    const expandedPrompt = expanding ? await textFrom(url, ticket, BOX.told) : null;
    return { image, expandedPrompt };
  };

  let painted: Awaited<ReturnType<typeof paint>>;
  try {
    painted = await paint();
  } catch (err) {
    if (!ranOutOfMemory(err)) throw err;
    // Have ComfyUI let go of the models it's holding, give Windows a moment, and try once more.
    console.warn('ComfyUI ran out of memory loading the model; freeing its memory and trying once more.');
    await freeMemory(url);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    painted = await paint();
  }
  return { ...painted, seed, width, height, seconds: (Date.now() - started) / 1000, model, machine: worker.name };
}

/** The text a "Preview as Text" box showed for a finished ticket (null if it showed none). */
async function textFrom(url: string, ticket: string, box: string): Promise<string | null> {
  const history = await askSafely(`${url}/history/${ticket}`, 10_000, 'reading the expanded prompt', async (res) => (await res.json()) as History);
  return history[ticket]?.outputs?.[box]?.text?.[0]?.trim() || null;
}
