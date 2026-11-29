// features/prism/server/lora/paths.ts — where the LoRA Maker keeps things. Everything lives OUTSIDE the repo.

import os from 'node:os';
import path from 'node:path';

/** One folder per LoRA project: its pictures, captions, settings file, log and results. */
export const LORA_ROOT = process.env.LORA_DATASETS_DIR ?? 'C:\\Users\\gdebo\\AI\\lora-datasets';

/** AI Toolkit (its own folder and its own Python environment). */
export const AI_TOOLKIT_DIR = process.env.AI_TOOLKIT_DIR ?? 'C:\\Users\\gdebo\\AI\\ai-toolkit';
export const AI_TOOLKIT_PYTHON = path.join(AI_TOOLKIT_DIR, '.venv', 'Scripts', 'python.exe');

/** The main ComfyUI's models folder: finished LoRAs are copied into its loras folder. */
export const COMFY_MODELS_DIR =
  process.env.COMFY_MODELS_DIR ?? 'C:\\Users\\gdebo\\AI\\ComfyUI_windows_portable\\ComfyUI\\models';

/** Where Hugging Face keeps models it has already downloaded. */
export const HF_CACHE_DIR = process.env.HF_HUB_CACHE ?? path.join(os.homedir(), '.cache', 'huggingface', 'hub');

/** The two ComfyUIs whose queues must be empty before training starts (and that get freed). */
export const COMFY_URLS = [
  process.env.COMFY_URL ?? 'http://127.0.0.1:8188',
  process.env.SEPARATE_COMFY_URL ?? 'http://127.0.0.1:8189',
];