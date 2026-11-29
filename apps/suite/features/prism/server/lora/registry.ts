// features/prism/server/lora/registry.ts — the LoRAs you trained, as extra art styles for Prism.
//
// When a training finishes, the LoRA file is copied into ComfyUI's loras folder and one line is
// added to <LORA_ROOT>\registry.json. Prism's style list is those lines on top of the built-in
// styles (features/prism/config/styles.ts), so a LoRA appears in the Art style dropdown, and features/prism/server/comfy.ts
// loads it when its base model paints.

import fs from 'node:fs';
import path from 'node:path';
import { LORA_ROOT } from './paths.ts';
import type { PrismModelId } from '../../config/models.ts';
import type { PrismStyle } from '../../config/styles.ts';

export interface RegisteredLora {
  /** The project it came from (also its style id: "lora-<project>"). */
  project: string;
  name: string;
  trigger: string;
  model: PrismModelId;
  /** File name in ComfyUI's models\loras folder. */
  file: string;
  strength: number;
  at: string;
}

const registryFile = () => path.join(LORA_ROOT, 'registry.json');
let cache: { mtime: number; list: RegisteredLora[] } | null = null;

export function readRegistry(): RegisteredLora[] {
  try {
    const mtime = fs.statSync(registryFile()).mtimeMs;
    if (cache?.mtime === mtime) return cache.list;
    const list = JSON.parse(fs.readFileSync(registryFile(), 'utf8')) as RegisteredLora[];
    cache = { mtime, list: Array.isArray(list) ? list : [] };
    return cache.list;
  } catch {
    return [];
  }
}

/** Add (or replace, for the same project and model) a LoRA. */
export function register(entry: RegisteredLora): void {
  const list = readRegistry().filter((l) => !(l.project === entry.project && l.model === entry.model));
  list.push(entry);
  fs.mkdirSync(LORA_ROOT, { recursive: true });
  fs.writeFileSync(registryFile(), JSON.stringify(list, null, 2));
  cache = null;
}

export const styleIdFor = (project: string) => `lora-${project}`;

/** The registered LoRAs as Prism art styles: one per project, with a LoRA for each model it was trained on. */
export function customStyles(): PrismStyle[] {
  const byProject = new Map<string, PrismStyle>();
  for (const l of readRegistry()) {
    const style =
      byProject.get(l.project) ??
      ({ id: styleIdFor(l.project), name: `${l.name} (LoRA)`, words: '', lead: l.trigger, loras: {} } satisfies PrismStyle);
    style.loras = { ...style.loras, [l.model]: { file: l.file, strength: l.strength } };
    byProject.set(l.project, style);
  }
  return [...byProject.values()];
}