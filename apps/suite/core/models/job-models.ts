// core/models/job-models.ts - which model or worker runs each kind of creative job.
//
// Creator's Paradise rule: the Flicker does not pick one model for the whole session; each tool looks
// its job up here (and may take a per-call override from its `model` argument, checked against `allowed`).
// Change a default here and every Flicker, and later the canvas, follows.

import { AUTO_MODEL, CLOUD_MODEL, KIMI_MODEL, PAGE_MODELS, isCloudModel } from '@/core/models/catalog';
import { PRISM_MODELS, type PrismModelId } from '@/features/prism/config/models';

export type JobKind = 'image' | 'image_edit' | 'code_quick' | 'code_deep' | 'assistant_chat';

export interface JobModelRule {
  /** Used when the caller doesn't pick one. */
  default: string;
  /** What a caller may pick instead (checked, so a bot can't name anything else). */
  allowed: readonly string[];
  /** Where it runs, for people reading this table. */
  where: string;
}

// Cloud Painting costs money and sends the prompt out of the house, so Flickers never pick it.
const LOCAL_PRISM = PRISM_MODELS.filter((m) => !('cloud' in m && m.cloud)).map((m) => m.id) as PrismModelId[];

// Local chat models on this machine's Ollama (the Raider). The Alienware coding models
// (primary-80b, assist-30b) are not in this list, so a setting cannot send Lumen or a helper Flicker there.
const RAIDER_CHAT = PAGE_MODELS.chat.map((m) => m.id);

export const JOB_MODELS: Record<JobKind, JobModelRule> = {
  image: { default: 'qwen-image', allowed: LOCAL_PRISM, where: 'Raider GPU queue (ComfyUI)' },
  image_edit: { default: 'qwen-image', allowed: LOCAL_PRISM, where: 'Raider GPU queue (ComfyUI)' },
  // Creative code stays on the Raider so it never shares the Alienware with a Coder Flicker.
  code_quick: { default: 'qwen2.5-coder:7b', allowed: ['qwen2.5-coder:7b', 'qwen3.5:9b', 'gemma4:12b'], where: 'Raider Ollama' },
  code_deep: { default: 'gemma4:12b', allowed: ['gemma4:12b', 'qwen2.5-coder:7b', 'qwen3.5:9b'], where: 'Raider Ollama' },
  // Lumen and everyday (helper) Flickers: Raider Ollama, or Cloud Fish only when picked. Never the Alienware.
  assistant_chat: {
    default: 'gemma4:12b',
    allowed: [...RAIDER_CHAT, AUTO_MODEL, CLOUD_MODEL, KIMI_MODEL],
    where: 'Raider Ollama (Cloud Fish only when picked)',
  },
};

/** The model for a job: the caller's pick if it's allowed, otherwise the default. */
export function jobModel(kind: JobKind, pick?: unknown): string {
  const rule = JOB_MODELS[kind];
  return typeof pick === 'string' && rule.allowed.includes(pick) ? pick : rule.default;
}

/**
 * The model a Lumen chat or helper Flicker may use. Cloud ids Auto already resolved
 * (glm-5.3, etc.) are kept; primary-80b and assist-30b never pass through.
 */
export function resolveAssistantModel(pick?: unknown): string {
  const rule = JOB_MODELS.assistant_chat;
  if (typeof pick === 'string' && (rule.allowed.includes(pick) || isCloudModel(pick))) return pick;
  return rule.default;
}
