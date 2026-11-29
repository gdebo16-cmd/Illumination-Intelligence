// core/queue/gpu/router.ts — which machine should run a ComfyUI job?
//
// Every job says what it needs (GpuNeeds below). Every machine has a profile
// (core/queue/gpu-workers.ts) and a live state (core/queue/gpu/health.ts). rankWorkers() lists the machines
// that CAN run the job, best first. The queue (core/queue/queue.ts) then takes the first one that's free.
//
// The rules, in order:
//   1. The machine must be online and have every model file the job loads.
//   2. RAM-heavy jobs go to the machine with the most ordinary memory first.
//   3. A machine whose card fits the whole model beats one that has to spill part of it into RAM.
//   4. Among machines that fit, the SMALLEST card wins, so the big card stays free for big jobs.
//      (A FLUX.2 Klein picture prefers the Alienware's 8 GB and overflows to the Raider's 16 GB.)
//   5. Among machines that have to spill, the BIGGEST card wins, since it spills the least.
//      (A big video model prefers the Raider and overflows to the Alienware, if it has the files.)

import type { WorkerState } from './health.ts';

export interface GpuNeeds {
  /** What the job is, for logs and messages: e.g. "FLUX.2 Klein picture". */
  label: string;
  /** About how much graphics-card memory (VRAM) the model needs, in GB. */
  vramGB: number;
  /** True for jobs that use lots of ordinary memory (RAM): they prefer the machine with the most. */
  ramHeavy?: boolean;
  /** Every model file the job's recipe loads. A machine missing any of them can't run it. */
  files: string[];
  /**
   * File names for one model that ships under more than one name (.pth and .safetensors).
   * A machine needs at least one of them. Leave it out when every file in `files` is enough.
   */
  oneOf?: string[];
  /** Add-on boxes of our own that the recipe uses (OUR_BOXES in core/queue/gpu/health.ts). A machine without one can't run it. */
  boxes?: string[];
}

// How much of a machine's RAM a model may spill into. ComfyUI can keep part of a model in RAM
// when the card is too small; it's slower, but it works. Half the RAM leaves room for Windows.
const RAM_SPILL_SHARE = 0.5;

const fitsOnCard = (needs: GpuNeeds, s: WorkerState) => s.worker.vramGB >= needs.vramGB;
const fitsWithSpill = (needs: GpuNeeds, s: WorkerState) =>
  s.worker.vramGB + s.worker.ramGB * RAM_SPILL_SHARE >= needs.vramGB;
const hasFiles = (needs: GpuNeeds, s: WorkerState) =>
  needs.files.every((file) => s.files.has(file))
  && (needs.boxes ?? []).every((box) => s.boxes.has(box))
  && (!needs.oneOf?.length || needs.oneOf.some((file) => s.files.has(file)));

/** The machines that can run this job, best first. Empty when none can. */
export function rankWorkers(needs: GpuNeeds, states: WorkerState[]): WorkerState[] {
  const able = states.filter((s) => s.online && hasFiles(needs, s) && fitsWithSpill(needs, s));
  return able.sort((a, b) => {
    if (needs.ramHeavy && a.worker.ramGB !== b.worker.ramGB) return b.worker.ramGB - a.worker.ramGB;
    const aFits = fitsOnCard(needs, a);
    const bFits = fitsOnCard(needs, b);
    if (aFits !== bFits) return aFits ? -1 : 1;
    return aFits ? a.worker.vramGB - b.worker.vramGB : b.worker.vramGB - a.worker.vramGB;
  });
}

/** A message for when no machine can run the job: what's missing, in plain words. */
export function noWorkerMessage(needs: GpuNeeds, states: WorkerState[]): string {
  const online = states.filter((s) => s.online);
  if (!online.length) return 'ComfyUI isn’t running on any machine. Start it with run_nvidia_gpu.bat and try again.';
  const missing = needs.files.filter((file) => !online.some((s) => s.files.has(file)));
  const oneOfMissing = Boolean(needs.oneOf?.length) && !online.some((s) => needs.oneOf!.some((file) => s.files.has(file)));
  // A machine that is not answering may be the very one that has the model, so its files can't be
  // called missing. (Seen 2026-11-28: this PC's ComfyUI had lost its graphics card, the other PC was
  // on, and Eclipse was told its five model files weren't downloaded. They were.) No file names in
  // this message: the apps' own error wording looks for file names to say "not downloaded".
  const away = states.filter((s) => !s.online).map((s) => s.worker.name);
  if ((missing.length || oneOfMissing) && away.length) {
    const names = away.join(' and ');
    const others = online.map((s) => s.worker.name).join(' and ');
    return `${needs.label}: ComfyUI on ${names} isn’t answering, and ${others} can’t do this one. On ${names}, close ComfyUI’s window and start run_nvidia_gpu.bat again, then try once more.`;
  }
  const noBox = (needs.boxes ?? []).filter((box) => !online.some((s) => s.boxes.has(box)));
  if (noBox.length && !missing.length) {
    return `${needs.label}: ComfyUI doesn’t have the add-on ${noBox.join(', ')} yet. Copy it into ComfyUI’s custom_nodes folder and start ComfyUI again.`;
  }
  if (missing.length) {
    return `${needs.label}: the model isn’t downloaded into ComfyUI on any machine yet (missing ${missing.join(', ')}). Pick another model, or add its files first.`;
  }
  const oneOf = needs.oneOf ?? [];
  if (oneOf.length && !online.some((s) => oneOf.some((file) => s.files.has(file)))) {
    return `${needs.label}: ComfyUI doesn’t have ${oneOf.join(' or ')} yet. Add one of those files and try again.`;
  }
  return `${needs.label}: no machine has every file it needs, or enough memory for it.`;
}
