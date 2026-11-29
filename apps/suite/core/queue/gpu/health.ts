// core/queue/gpu/health.ts — asking each machine's ComfyUI how it's doing.
//
// For every worker in core/queue/gpu-workers.ts the router wants three answers:
//   online?  does ComfyUI answer /system_stats within a moment?
//   busy?    does ComfyUI's own /queue have anything running or waiting?
//   files?   which model files can it load? (the lists its Load boxes show, from /object_info)
// Asking takes time, so answers are remembered for a few seconds (the file lists for a minute).

import type { GpuWorker } from '../gpu-workers.ts';

export interface WorkerState {
  worker: GpuWorker;
  online: boolean;
  /** ComfyUI already has work running or waiting (maybe someone using its page directly). */
  comfyBusy: boolean;
  /** The model files this ComfyUI can load. Empty when it's offline. */
  files: Set<string>;
  /** Which of our own add-on boxes (OUR_BOXES) this ComfyUI has. Empty when it's offline. */
  boxes: Set<string>;
}

// Boxes that come from an add-on of our own, copied into a ComfyUI's custom_nodes folder by hand. A job
// whose recipe uses one names it in its needs (core/queue/gpu/router.ts), so it only goes to a machine
// that has it. AriaVoiceTimbre: features/aria/server/comfy-node/aria_voice.py.
const OUR_BOXES = ['AriaVoiceTimbre'];

/** Does this ComfyUI know a box? (It answers with an empty list for one it doesn't.) */
async function hasBox(comfyUrl: string, box: string): Promise<boolean> {
  const info = (await getJson(`${comfyUrl}/object_info/${encodeURIComponent(box)}`, 5_000)) as Record<string, unknown>;
  return box in info;
}

// The boxes that load a model file, and the setting in each that names the file.
export const LOADERS: Record<string, string> = {
  UNETLoader: 'unet_name',
  CLIPLoader: 'clip_name',
  VAELoader: 'vae_name',
  UpscaleModelLoader: 'model_name', // Prism's Fast 4×, Photo 4×, and the 8K 2× pass
  LoraLoaderModelOnly: 'lora_name', // an art style's LoRA, and the Wan 14B Lightning add-ons
  UnetLoaderGGUF: 'unet_name', // slimmed-down GGUF models (the Wan 14B video halves)
  'RIFE VFI': 'ckpt_name', // Smooth: RIFE frame interpolation (the names it offers, downloaded or not)
  LoadBackgroundRemovalModel: 'bg_removal_name', // Prism's Remove background button, and Eclipse
  CLIPVisionLoader: 'clip_name', // Eclipse's TRELLIS.2 picture reader (dino_v3)
  CheckpointLoaderSimple: 'ckpt_name', // an all-in-one model file: Aria's Stable Audio 3 and ACE-Step
  MMAudioModelLoader: 'mmaudio_model', // Aria's sound for a video (the names in ComfyUI's models/mmaudio folder)
};

// Load boxes that come from an add-on (custom node) rather than ComfyUI itself. A machine
// without the add-on simply offers none of their files; it isn't counted as offline.
// UnetLoaderGGUF is from ComfyUI-GGUF (city96) and RIFE VFI from ComfyUI-Frame-Interpolation
// (Fannovel16), both installed with ComfyUI Manager. MMAudioModelLoader is from ComfyUI-MMAudio (kijai).
const ADD_ON_LOADERS = new Set(['UnetLoaderGGUF', 'RIFE VFI', 'MMAudioModelLoader']);

const ONLINE_FOR_MS = 3_000; // re-check a machine that answered after this long
const OFFLINE_FOR_MS = 15_000; // and one that didn't after this long
const FILES_FOR_MS = 60_000; // model files change rarely (only when you copy one in)
const ASK_TIMEOUT_MS = 1_500; // on the home network ComfyUI answers in a few milliseconds

async function getJson(url: string, timeoutMs = ASK_TIMEOUT_MS): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

/** The files ComfyUI offers in one kind of Load box: the same list its dropdown shows. */
export async function filesOffered(comfyUrl: string, loader: string): Promise<string[]> {
  const info = (await getJson(`${comfyUrl}/object_info/${encodeURIComponent(loader)}`, 5_000)) as Record<
    string,
    { input?: { required?: Record<string, unknown[]> } }
  >;
  const setting = info[loader]?.input?.required?.[LOADERS[loader]] ?? [];
  // Usually [[file, file, ...]]; some ComfyUI versions send ["COMBO", { options: [file, ...] }].
  if (Array.isArray(setting[0])) return setting[0] as string[];
  return (setting[1] as { options?: string[] } | undefined)?.options ?? [];
}

type Status = { at: number; online: boolean; comfyBusy: boolean };
const statuses = new Map<string, Status>();
const fileLists = new Map<string, { at: number; files: Set<string>; boxes: Set<string> }>();

async function askStatus(worker: GpuWorker): Promise<Status> {
  try {
    const [, queue] = await Promise.all([
      getJson(`${worker.url}/system_stats`),
      getJson(`${worker.url}/queue`) as Promise<{ queue_running?: unknown[]; queue_pending?: unknown[] }>,
    ]);
    const comfyBusy = Boolean(queue.queue_running?.length || queue.queue_pending?.length);
    return { at: Date.now(), online: true, comfyBusy };
  } catch {
    return { at: Date.now(), online: false, comfyBusy: false };
  }
}

/** How one machine is doing right now (from memory when we asked very recently). */
export async function checkWorker(worker: GpuWorker): Promise<WorkerState> {
  let status = statuses.get(worker.id);
  const maxAge = status?.online ? ONLINE_FOR_MS : OFFLINE_FOR_MS;
  if (!status || Date.now() - status.at > maxAge) {
    status = await askStatus(worker);
    statuses.set(worker.id, status);
  }
  if (!status.online) return { worker, online: false, comfyBusy: false, files: new Set(), boxes: new Set() };

  let list = fileLists.get(worker.id);
  if (!list || Date.now() - list.at > FILES_FOR_MS) {
    try {
      const names = await Promise.all(
        Object.keys(LOADERS).map((loader) => {
          const asking = filesOffered(worker.url, loader);
          return ADD_ON_LOADERS.has(loader) ? asking.catch(() => [] as string[]) : asking;
        }),
      );
      const boxes = await Promise.all(OUR_BOXES.map((box) => hasBox(worker.url, box).catch(() => false)));
      list = { at: Date.now(), files: new Set(names.flat()), boxes: new Set(OUR_BOXES.filter((_, i) => boxes[i])) };
      fileLists.set(worker.id, list);
    } catch {
      // It answered a moment ago but not now: treat it as offline for a while.
      statuses.set(worker.id, { at: Date.now(), online: false, comfyBusy: false });
      return { worker, online: false, comfyBusy: false, files: new Set(), boxes: new Set() };
    }
  }
  return { worker, online: true, comfyBusy: status.comfyBusy, files: list.files, boxes: list.boxes };
}

/** How every machine is doing, all asked at the same time. */
export const checkWorkers = (workers: GpuWorker[]) => Promise.all(workers.map(checkWorker));

/** Forget what we know about a machine's queue, so the next check asks it again. */
export function forgetStatus(workerId: string): void {
  statuses.delete(workerId);
}

/** Forget everything about a machine (after it failed a job), files included. */
export function forgetWorker(workerId: string): void {
  statuses.delete(workerId);
  fileLists.delete(workerId);
}
