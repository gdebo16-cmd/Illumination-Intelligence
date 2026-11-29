// core/models/painters.ts - the picture models in Prism's "Model" dropdown (passed on by features/prism/config/models.ts).
//
// Each model has its own two recipe files in features/prism/server (one for making a picture from words,
// one for editing a picture). features/prism/server/comfy.ts lists which recipe files belong to which model.
// A model can only be picked once its files are in ComfyUI's models folder; until then the
// dropdown shows it greyed out as "not downloaded yet".
//
// The first entry is the default (Qwen). It's also the one Umbra's bots paint with.
//
// FLUX 3 "Masterpiece" was taken out of this list in November 2026 (Qwen paints better text and
// layouts). Its files and recipes (features/prism/server/flux3-klein-*.json) are still on disk.
//
// "Cloud Painting" is different: it's painted online by a far bigger model (features/prism/server/cloud.ts),
// costs money for every picture, and sends your prompt out of the house. It's last in the list
// and is only ever used when someone picks it by hand in the dropdown.

interface PrismModel {
  id: string;
  name: string;
  /** One line shown under the dropdown when this model is picked. */
  note: string;
  /**
   * True when the model comes with a "prompt expander": a second language model that rewrites
   * your short prompt into a long, detailed one before the picture is painted. Prism then shows
   * an "Expand my prompt" switch for it.
   */
  expands: boolean;
  /**
   * About how much graphics-card memory (VRAM) it needs, in GB. The GPU queue uses this to pick
   * a machine (core/queue/gpu/router.ts): a model that fits in 8 GB prefers the Alienware.
   */
  vramGB: number;
  /** True for a model that runs online, not on these machines (features/prism/server/cloud.ts). */
  cloud?: boolean;
}

export const PRISM_MODELS = [
  {
    id: 'qwen-image',
    name: 'Qwen',
    note: 'Qwen-Image 2.1: the all-rounder. Good at readable text and following your layout, and it edits pictures too. About 25 seconds a picture.',
    expands: true,
    // Peak card memory seen in the bake-off (15.6 GB of 16): the painter, an 8B text reader and the expander.
    vramGB: 16,
  },
  { id: 'flux2-klein', name: 'Quicksketch', note: 'The quick one: it paints a picture in 4 steps.', expands: false, vramGB: 8 },
  {
    id: 'minimax-h3',
    name: 'Precision',
    note: 'MiniMax H3 at 2048 px: the most exact one, and the slowest (about a minute). It runs in its own ComfyUI (port 8189), which Prism starts when needed.',
    expands: true,
    vramGB: 16,
  },
  {
    id: 'cloud-painting',
    name: 'Cloud Painting',
    // 30.17 Comfy credits a picture at 2K, at 211 credits to the dollar (November 2026).
    note: 'Painted online by FLUX 3 at 2K, sharper than this computer can manage. About 14¢ a picture, and your prompt leaves the house.',
    expands: false,
    vramGB: 0,
    cloud: true,
  },
] as const satisfies readonly PrismModel[];

export type PrismModelId = (typeof PRISM_MODELS)[number]['id'];

export const DEFAULT_PRISM_MODEL: PrismModelId = PRISM_MODELS[0].id;

export const CLOUD_PAINTING = 'cloud-painting' satisfies PrismModelId;
/** The models painted on these machines: the ones with recipe files in features/prism/server. */
export type LocalPrismModelId = Exclude<PrismModelId, typeof CLOUD_PAINTING>;
export const isCloudPainting = (id: unknown): id is typeof CLOUD_PAINTING => id === CLOUD_PAINTING;

/** The model with this id. Anything unknown (or left out) gives the default model. */
export function findPrismModel(id: unknown): (typeof PRISM_MODELS)[number] {
  return PRISM_MODELS.find((m) => m.id === id) ?? PRISM_MODELS[0];
}
