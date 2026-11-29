// features/prism/server/cutout.ts — removing a picture's background with ComfyUI.
//
// One recipe, cutout-workflow.json, run like any other Prism picture (upload, order, wait, pick up):
//   load your picture → find the subject → make everything else see-through → save.
// The model (BiRefNet) doesn't repaint anything. It draws a mask of the subject, and that mask
// becomes the picture's "alpha": how see-through each pixel is. The result is a PNG, because
// PNG files can carry that fourth channel and JPEG files can't.
//
// The model file lives in ComfyUI's models/background_removal folder.

import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_WORKER, type GpuWorker } from '../../../core/queue/gpu-workers.ts';
import type { GpuNeeds } from '../../../core/queue/gpu/router.ts';
import { freeMemory, order, pickUp, ranOutOfMemory, upload, waitFor, type Workflow } from './comfy.ts';

const RECIPE = 'cutout-workflow.json';
/** The model's file, in ComfyUI's models/background_removal folder. */
export const CUTOUT_MODEL = 'birefnet.safetensors';
// Boxes we fill in or read from. The numbers match the recipe file.
const BOX = { model: '1', picture: '14', save: '13' };

const readRecipe = () => JSON.parse(fs.readFileSync(path.join(process.cwd(), 'features', 'prism', 'server', RECIPE), 'utf8')) as Workflow;

/**
 * What a cut-out needs from a machine: the model's file, and only a little graphics memory.
 * Naming the file here (not reading it out of the recipe) means only a machine that really has
 * it is picked; a machine without it would refuse the job.
 */
export function cutoutNeeds(): GpuNeeds {
  return { label: 'Remove background', vramGB: 4, files: [CUTOUT_MODEL] };
}

/** Remove the background from one picture, on the machine the queue picked. */
export async function cutoutImage(
  png: Buffer,
  worker: GpuWorker = LOCAL_WORKER,
): Promise<{ image: Buffer; seconds: number; machine: string }> {
  const { url } = worker;
  const started = Date.now();
  const cut = async () => {
    const workflow = readRecipe();
    workflow[BOX.model].inputs.bg_removal_name = CUTOUT_MODEL;
    workflow[BOX.picture].inputs.image = await upload(url, png);
    const ticket = await order(url, workflow);
    return pickUp(url, await waitFor(url, ticket, BOX.save), 120_000); // big pictures take longer to download
  };

  let image: Buffer;
  try {
    image = await cut();
  } catch (err) {
    if (!ranOutOfMemory(err)) throw err;
    // The same recovery as pictures: let ComfyUI drop what it's holding, then try once more.
    console.warn('ComfyUI ran out of memory removing a background; freeing its memory and trying once more.');
    await freeMemory(url);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    image = await cut();
  }
  return { image, seconds: (Date.now() - started) / 1000, machine: worker.name };
}
