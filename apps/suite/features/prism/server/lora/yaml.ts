// features/prism/server/lora/yaml.ts — AI Toolkit's settings files, written from safe defaults.
//
// Every string goes through JSON.stringify, which is also valid YAML, so quotes and Windows
// backslashes in names and paths can't break the file. The Klein settings are the ones that
// trained the Eldrid Tales LoRA on this laptop (C:\Users\gdebo\AI\ai-toolkit\config\eldrid_parchment_klein4b.yaml).

import path from 'node:path';
import { findLoraBase, type LoraBaseId } from '../../config/lora-bases.ts';
import { IMAGE_EXTS, imagesDir, projectDir, type LoraProject } from './projects.ts';

const q = (s: string) => JSON.stringify(s);

export interface TrainSettings {
  rank: number;
  steps: number;
}

export const clampSettings = (base: LoraBaseId, s: Partial<TrainSettings>): TrainSettings => {
  const rank = Math.round(Number(s.rank) || 16);
  const steps = Math.round(Number(s.steps) || findLoraBase(base)?.defaultSteps || 1500);
  return { rank: Math.min(64, Math.max(8, rank)), steps: Math.min(4000, Math.max(200, steps)) };
};

/** AI Toolkit's name for this run, also the name of its output folder and its final file. */
export const runName = (project: LoraProject) => `${project.id}_${project.base}`;

export function buildTrainYaml(project: LoraProject, settings: TrainSettings): string {
  const qwen = project.base === 'qwen-image-2-1';
  const { rank, steps } = settings;
  const name = runName(project);
  const model = qwen
    ? `      model:
        # The Comfy-Org files (the same ones Prism uses) are found in ComfyUI's models folder
        # (MODELS_PATH is set to it when the job starts). Only the small config and tokenizer
        # files of Qwen/Qwen-Image-2.1 come from Hugging Face.
        name_or_path: "Comfy-Org/Qwen-Image-2.1"
        arch: "qwen_image_2"
        quantize: true
        quantize_te: true
        qtype: "convrot8"
        qtype_te: "convrot8"
        low_vram: true
        model_kwargs:
          rgba: false`
    : `      model:
        name_or_path: "black-forest-labs/FLUX.2-klein-base-4B"
        arch: "flux2_klein_4b"
        quantize: true
        quantize_te: true
        qtype: "qfloat8"
        low_vram: true
        model_kwargs:
          match_target_res: false`;
  return `# Written by Prism's LoRA Maker for "${project.name}". Run from the AI Toolkit folder:
#   .venv\\Scripts\\python.exe run.py <this file>
---
job: extension
config:
  name: ${q(name)}
  process:
    - type: 'sd_trainer'
      training_folder: ${q(path.join(projectDir(project.id), 'output'))}
      device: cuda:0
      trigger_word: ${q(project.trigger)}
      network:
        type: "lora"
        linear: ${rank}
        linear_alpha: ${rank}
      save:
        dtype: float16
        save_every: 500
        max_step_saves_to_keep: 3
        push_to_hub: false
      datasets:
        - folder_path: ${q(imagesDir(project.id))}
          caption_ext: "txt"
          caption_dropout_rate: 0
          cache_latents_to_disk: true
          resolution: ${qwen ? '[ 768 ]' : '[ 512, 768 ]'}
      train:
        batch_size: 1
        steps: ${steps}
        gradient_accumulation: 1
        train_unet: true
        train_text_encoder: false
        gradient_checkpointing: true
        cache_text_embeddings: true
        disable_sampling: true
        skip_first_sample: true
        noise_scheduler: "flowmatch"
        timestep_type: ${q(qwen ? 'shift' : 'weighted')}
        optimizer: "adamw8bit"
        lr: 1e-4
        optimizer_params:
          weight_decay: 1e-5
        ema_config:
          use_ema: false
        dtype: bf16
${model}
      sample:
        sampler: "flowmatch"
        sample_every: ${steps + 1000}
        width: 768
        height: 768
        prompts:
          - "[trigger]"
        neg: ""
        seed: 42
        walk_seed: false
        guidance_scale: ${qwen ? 3 : 4}
        sample_steps: 25
meta:
  name: "[name]"
  version: '1.0'
`;
}

export const CAPTION_MODEL = 'Qwen/Qwen3-VL-4B-Instruct';

export function buildCaptionYaml(project: LoraProject, recaption: boolean): string {
  return `# Written by Prism's LoRA Maker: AI Toolkit's Qwen3-VL captioner writes a .txt next to each picture.
---
job: extension
config:
  name: ${q(`caption_${project.id}`)}
  process:
    - type: "Qwen3VLCaptioner"
      caption:
        model_name_or_path: ${q(CAPTION_MODEL)}
        path_to_caption: ${q(imagesDir(project.id))}
        extensions: [${IMAGE_EXTS.map((e) => q(e.slice(1))).join(', ')}]
        caption_extension: "txt"
        recaption: ${recaption}
        dtype: "bf16"
        device: "cuda"
        quantize: false
        low_vram: false
        thinking: false
        max_res: 512
        max_new_tokens: 160
        caption_prompt: ${q(
          'Caption this image as if you were going to try to generate it with an image generator. Be thorough and describe everything in the image. Be decisive by stating things as they are. Do not say things like "It appears that" or "possibly". Start out with things like "A person on the beach" or "A black dragon". No preamble. Just get to the point.',
        )}
`;
}