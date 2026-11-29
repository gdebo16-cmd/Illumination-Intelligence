// core/queue/gpu/comfy-client.ts - talking to a ComfyUI: the steps every app that uses it shares.
//
// Prism (pictures, videos) and Eclipse (3D figures) both hand ComfyUI a recipe and collect the result:
//   0. UPLOAD   put a picture in ComfyUI's input folder (only when a recipe starts from one)
//   1. ORDER    send the recipe, get a ticket number back
//   2. WAIT     keep asking "is ticket X ready?" until it is (or ComfyUI reports an error)
//   3. PICK UP  download the result
// Each step takes `url`, the address of the ComfyUI the GPU queue picked (core/queue/queue.ts).
// What goes INTO a recipe is each app's own business (features/prism/server/comfy.ts,
// features/eclipse/server/figure.ts). Moved here from Prism in Project Twilight, Phase B.

import { LOADERS } from './health.ts';

// Shape of one box in the recipe file.
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

/** Every model file a recipe loads, read from its Load boxes (LOADERS is in core/queue/gpu/health.ts). */
export function modelFiles(workflow: Workflow): string[] {
  return Object.values(workflow)
    .filter((box) => LOADERS[box.class_type])
    .map((box) => String(box.inputs[LOADERS[box.class_type]]));
}

/**
 * Step 0, UPLOAD (editing only): put the picture in ComfyUI's input folder, like the
 * "choose file to upload" button on a Load Image box. Returns the name to put in the recipe.
 */
export async function upload(url: string, png: Buffer): Promise<string> {
  const form = new FormData();
  const name = `edit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.png`;
  form.append('image', new Blob([new Uint8Array(png)], { type: 'image/png' }), name);
  form.append('subfolder', 'prism');
  form.append('type', 'input');
  const res = await fetch(`${url}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`ComfyUI wouldn't take the picture (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { name: string; subfolder?: string };
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

/** Step 0 for a video: put it in ComfyUI's input folder, for a Load Video box. Returns the name to put in the recipe. */
export async function uploadVideo(url: string, mp4: Buffer): Promise<string> {
  return uploadFile(url, mp4, 'video', 'mp4', 'video/mp4');
}

/** The same for a sound recording (a .wav, or an .mp3 when `ending` says so), for a recipe's "Load Audio" box. */
export async function uploadAudio(url: string, sound: Buffer, ending: 'wav' | 'mp3' = 'wav'): Promise<string> {
  return uploadFile(url, sound, 'audio', ending, ending === 'mp3' ? 'audio/mpeg' : 'audio/wav');
}

async function uploadFile(url: string, file: Buffer, what: string, ending: string, type: string): Promise<string> {
  const form = new FormData();
  const name = `${what}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ending}`;
  // (ComfyUI has one upload address for every kind of file; it calls the field "image".)
  form.append('image', new Blob([new Uint8Array(file)], { type }), name);
  form.append('type', 'input');
  const res = await fetch(`${url}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`ComfyUI wouldn't take the ${what} (${res.status}): ${await res.text()}`);
  const data = (await res.json()) as { name: string; subfolder?: string };
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

/**
 * Ask ComfyUI something that's safe to ask twice, and `read` the answer, with a time limit for
 * both. Tries up to 3 times if the network hiccups (the Alienware is on Wi-Fi). Only used for
 * questions and downloads, never for ORDER, which would paint the picture twice.
 */
export async function askSafely<T>(address: string, timeoutMs: number, step: string, read: (res: Response) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(await fetch(address, { signal: AbortSignal.timeout(timeoutMs) }));
    } catch (err) {
      if (attempt >= 3) throw new Error(`ComfyUI didn't answer (${step}): ${(err as Error).message}`);
      console.warn(`ComfyUI didn't answer (${step}, try ${attempt} of 3); asking again.`);
    }
  }
}

/**
 * Step 1, ORDER: hand the recipe to ComfyUI. Returns the ticket number.
 * `extraData` rides along with the recipe: a cloud job's account key (features/prism/server/cloud.ts).
 */
export async function order(url: string, workflow: Workflow, extraData?: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${url}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow, ...(extraData ? { extra_data: extraData } : {}) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    // ComfyUI explains what's wrong with the recipe (e.g. a missing model file).
    throw new Error(`ComfyUI rejected the job (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { prompt_id: string };
  return data.prompt_id;
}

// What ComfyUI says about a finished picture: its file name and folder.
export interface ImageInfo {
  filename: string;
  subfolder: string;
  type: string;
}

// ComfyUI's notes on a ticket: how it went, and what each box that shows something produced
// (a Save box lists pictures, a "Preview as Text" box lists text).
export type History = Record<string, {
  status?: { status_str?: string; messages?: [string, { exception_message?: string; node_type?: string }][] };
  outputs?: Record<string, { images?: ImageInfo[]; audio?: ImageInfo[]; text?: string[] }>;
}>;

/**
 * Step 2, WAIT: ask about the ticket every half second until it's done.
 * `saveBox` is the box whose result we want (videos come out of a different box than pictures).
 */
export async function waitFor(url: string, ticket: string, saveBox: string, timeoutSeconds = 300): Promise<ImageInfo> {
  const giveUpAt = Date.now() + timeoutSeconds * 1000;

  while (Date.now() < giveUpAt) {
    // Each question gets 10 seconds (3 tries); no answer means the machine has dropped off the network.
    const history = await askSafely(`${url}/history/${ticket}`, 10_000, 'is the job done?', async (res) => {
      if (!res.ok) throw new Error(`it answered ${res.status}`);
      return (await res.json()) as History;
    });
    const job = history[ticket];

    // An empty answer means "not ready yet".
    if (job) {
      if (job.status?.status_str === 'error') throw new Error(whyItFailed(job));
      // A Save box lists what it saved under "images" (pictures, videos) or "audio" (sounds).
      const picture = job.outputs?.[saveBox]?.images?.[0] ?? job.outputs?.[saveBox]?.audio?.[0];
      if (picture) return picture;
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  // We stop waiting, so ComfyUI must stop working: otherwise it keeps the graphics card for a job nobody
  // is waiting for, and everything sent after it sits behind it.
  await cancel(url, ticket);
  throw new Error(`ComfyUI didn't finish within ${timeoutSeconds} seconds.`);
}

/** What was said when a job was stopped on purpose (the line was cleared, or ComfyUI's own Cancel was pressed). */
export const STOPPED = 'This was stopped before it finished.';

/** Why a ticket ended in an error, in ComfyUI's words. A job that was stopped on purpose says STOPPED. */
export function whyItFailed(job: Pick<History[string], 'status'>): string {
  const messages = job.status?.messages ?? [];
  if (messages.some(([kind]) => kind === 'execution_interrupted')) return STOPPED;
  const problem = messages.find(([kind]) => kind === 'execution_error')?.[1];
  return `ComfyUI failed in ${problem?.node_type ?? 'a step'}: ${problem?.exception_message ?? 'unknown error'}`;
}

/**
 * Take a ticket back: out of ComfyUI's line if it is still waiting there, stopped if it is the one
 * being made. Other tickets are left alone. Never throws: it is tidying up, and may be too late.
 */
export async function cancel(url: string, ticket: string): Promise<void> {
  const send = (address: string, body: unknown) =>
    fetch(`${url}${address}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
  await send('/queue', { delete: [ticket] });
  // Naming the ticket makes ComfyUI stop only if THAT ticket is the one running.
  await send('/interrupt', { prompt_id: ticket });
}

/** Stop whatever a ComfyUI is making right now, leaving its line as it is (for cancelling one job, core/queue/queue.ts). */
export async function interrupt(url: string): Promise<void> {
  await fetch(`${url}/interrupt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
}

/** Stop whatever a ComfyUI is making and empty its line (for "clear the line", core/queue/queue.ts). */
export async function cancelEverything(url: string): Promise<void> {
  const send = (address: string, body: unknown) =>
    fetch(`${url}${address}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
  await send('/queue', { clear: true });
  await send('/interrupt', {});
}

/** Step 3, PICK UP: download the finished picture (over the network, from whichever machine made it). */
export async function pickUp(url: string, info: ImageInfo, timeoutMs = 15_000): Promise<Buffer> {
  const query = new URLSearchParams({ filename: info.filename, subfolder: info.subfolder, type: info.type });
  // The picture is already made, so a slow download is simply asked for again.
  return askSafely(`${url}/view?${query}`, timeoutMs, 'downloading the result', async (res) => {
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  });
}

/**
 * Ask ComfyUI to unload its models and give the memory back. The video model is big (10 GB)
 * and didn't fit next to the picture models, so videos clear the way first and tidy up after.
 */
export async function freeMemory(url: string): Promise<void> {
  await fetch(`${url}/free`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
    signal: AbortSignal.timeout(10_000),
  });
}

/**
 * True when ComfyUI failed because Windows had no memory left to load the model. It shows up
 * as "HostBuffer.read_file_slice failed" (Windows error 1450), and happens when a lot of other
 * programs are open or ComfyUI is still holding models from earlier.
 */
export const ranOutOfMemory = (err: unknown) => /read_file_slice|error=1450/i.test((err as Error)?.message ?? '');
