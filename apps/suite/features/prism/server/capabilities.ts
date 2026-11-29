// features/prism/server/capabilities.ts - Prism's picture actions as capabilities (make / edit), for Flickers now and
// the canvas later. Prism offers them to the suite through its plugin (features/prism/plugin.ts).

import { gpuQueue } from '@/core/queue/queue';
import { generateImage, imageNeeds, type ImageRequest } from '@/features/prism/server/comfy';
import { readImageFile, saveImage } from '@/features/prism/server/images';
import { prepareSource } from '@/features/prism/server/source';
import { PRISM_STYLES } from '@/features/prism/config/styles';
import { customStyles } from '@/features/prism/server/lora/registry';
import { JOB_MODELS, jobModel, type JobKind } from '@/core/models/job-models';
import { findPrismModel } from '@/features/prism/config/models';
import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability, type CreatorContext } from '@/core/creators/contract';
import type { ToolResult } from '@/core/creators/types';

const SHAPES: Record<string, { width: number; height: number }> = {
  square: { width: 1024, height: 1024 },
  portrait: { width: 832, height: 1216 },
  landscape: { width: 1216, height: 832 },
  phone: { width: 768, height: 1344 },
};

const MODEL_HELP =
  'Which painter: "qwen-image" (default all-rounder, readable text), "flux2-klein" (Quicksketch: fastest, rough drafts), "minimax-h3" (Precision: most exact, slowest). Leave out unless the user asks or the job clearly needs it.';

async function paint(kind: JobKind, a: Record<string, unknown>, ctx: CreatorContext): Promise<ToolResult> {
  const prompt = str(a.prompt);
  if (!prompt) throw new Error('No description given.');
  const model = findPrismModel(jobModel(kind, a.model)).id;
  const style = [...PRISM_STYLES, ...customStyles()].some((s) => s.id === a.style) ? (a.style as string) : 'none';

  let source: ImageRequest['source'];
  let sourceId: string | null = null;
  if (kind === 'image_edit') {
    sourceId = str(a.image_id);
    const file = sourceId ? readImageFile(ctx.userId, sourceId) : null;
    if (!file) throw new Error('That picture wasn’t found. Use list_creations (kind "images") to get a picture id.');
    source = await prepareSource(file);
  }
  const size = SHAPES[str(a.shape)] ?? SHAPES.square;
  const seed = typeof a.seed === 'number' && Number.isFinite(a.seed) ? Math.floor(Math.abs(a.seed)) % 2 ** 32 : undefined;
  const request: ImageRequest = { prompt, model, style, expand: a.expand !== false, seed, ...(source ? {} : size), source };

  // The GPU queue picks the machine (core/queue/gpu/router.ts) and passes it in as `worker`.
  const result = await gpuQueue
    .add((worker) => generateImage(request, worker), ctx.priority ?? 'high', 'comfy', { userId: ctx.userId, needs: imageNeeds(request) })
    .catch((err: Error) => {
      throw new Error(/fetch failed|ECONNREFUSED/i.test(err.message) ? 'Prism can’t paint right now: ComfyUI isn’t running.' : err.message);
    });
  const saved = saveImage(ctx.userId, prompt, style, result, source ? { sourceId } : undefined);
  // The picture is an asset (core/assets). When a Flicker asked for it, the index notes which one.
  madeByFlicker(ctx.userId, saved.id, ctx.botId);
  return {
    output:
      `The picture is finished and is shown to the user in the chat (and saved to their Prism gallery). Picture id: ${saved.id} (painter: ${result.model}, seed ${result.seed}). ` +
      'Pass that id as image_id to edit_image to change it. Do not paste its link.',
    summary: `${source ? 'Edited' : 'Painted'} with ${findPrismModel(result.model).name} in ${result.seconds.toFixed(1)}s`,
    image: { url: saved.url, prompt },
    assets: [saved.id],
  };
}

export const prismGenerate: Capability = {
  app: 'prism',
  toolName: 'make_image',
  group: 'make_image',
  jobKind: 'image',
  description:
    'Paint a picture with Prism, the local image generator. Describe the scene in vivid visual detail (subject, setting, light, mood). The picture is shown in the chat automatically. Returns the picture id.',
  parameters: params(
    {
      prompt: { type: 'string', description: 'A detailed visual description of the picture.' },
      style: { type: 'string', description: 'Art style id (see list_creations kind "styles"). Use "none" if unsure.' },
      shape: { type: 'string', enum: Object.keys(SHAPES), description: 'Picture shape. Default square.' },
      model: { type: 'string', enum: [...JOB_MODELS.image.allowed], description: MODEL_HELP },
      seed: { type: 'number', description: 'Same seed + same prompt gives the same picture.' },
    },
    ['prompt'],
  ),
  label: (a) => `Painting “${str(a.prompt).slice(0, 60)}”`,
  run: (a, ctx) => paint('image', a, ctx),
};

export const prismEdit: Capability = {
  app: 'prism',
  toolName: 'edit_image',
  group: 'creator',
  jobKind: 'image_edit',
  description:
    'Change one of the user’s existing Prism pictures with an instruction (e.g. "make it nighttime", "add a blue candle on the table"). The edit keeps the picture’s shape and is saved as a new picture. Needs the picture id.',
  parameters: params(
    {
      image_id: { type: 'string', description: 'The id of the picture to edit (from make_image or list_creations).' },
      prompt: { type: 'string', description: 'What to change, as an instruction.' },
      style: { type: 'string', description: 'Optional art style id. Use "none" if unsure.' },
      model: { type: 'string', enum: [...JOB_MODELS.image_edit.allowed], description: MODEL_HELP },
      seed: { type: 'number', description: 'Optional seed.' },
    },
    ['image_id', 'prompt'],
  ),
  label: (a) => `Editing a picture: “${str(a.prompt).slice(0, 50)}”`,
  run: (a, ctx) => paint('image_edit', a, ctx),
};

