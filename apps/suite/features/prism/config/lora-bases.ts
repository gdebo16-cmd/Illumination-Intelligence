// The models Prism's LoRA Maker can train a LoRA for.
//
// A LoRA is a small add-on file that teaches one model a look (an art style, a character) from
// 15 to 40 example pictures. It only works with the model it was trained on, so each entry here
// names the Prism model (features/prism/config/models.ts) that the finished LoRA is registered for.
// The training itself is done by AI Toolkit (C:\Users\gdebo\AI\ai-toolkit); features/prism/server/lora/yaml.ts
// writes its settings file for each base.

import type { PrismModelId } from './models.ts';

export interface LoraBase {
  id: string;
  name: string;
  /** The Prism model the finished LoRA will appear for. */
  prismModel: PrismModelId;
  /** False = shown greyed out in the picker. */
  enabled: boolean;
  /** One line under the picker. */
  note: string;
  /** Training steps to start with (the page lets you change it). */
  defaultSteps: number;
}

export const LORA_BASES = [
  {
    id: 'klein-4b',
    name: 'FLUX.2 Klein 4B (for Quicksketch)',
    prismModel: 'flux2-klein',
    enabled: true,
    note: 'Trains comfortably in 16 GB, about an hour or two. Its files are already on this computer.',
    defaultSteps: 1500,
  },
  {
    id: 'qwen-image-2-1',
    name: 'Qwen-Image-2.1 (for Qwen)',
    prismModel: 'qwen-image',
    enabled: true,
    note: 'Trains at 768 px with the 8-bit model. Probably fits in 16 GB but untested on this laptop, and every result is checked for a dead (all-zero) LoRA.',
    defaultSteps: 1800,
  },
  {
    id: 'minimax-h3',
    name: 'MiniMax H3 (for Precision)',
    prismModel: 'minimax-h3',
    enabled: false,
    note: 'Experimental, may not fit 16 GB.',
    defaultSteps: 1500,
  },
] as const satisfies readonly LoraBase[];

export type LoraBaseId = (typeof LORA_BASES)[number]['id'];

export const findLoraBase = (id: unknown): (typeof LORA_BASES)[number] | undefined => LORA_BASES.find((b) => b.id === id);