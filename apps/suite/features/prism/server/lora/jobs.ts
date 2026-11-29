// features/prism/server/lora/jobs.ts — captioning and training jobs: the GPU lock, starting, progress, cancel, finish.
//
// A job is `python run.py <yaml>` in AI Toolkit's own Python environment, started DETACHED (so it
// outlives the web server and a restart doesn't kill an overnight run), with everything it prints
// going to <project>\job.log. <project>\job.json remembers the process id. Nothing is pushed to the
// page: it asks for the project state every few seconds, and that is also when a finished job is
// wrapped up (lora_B check, copy into ComfyUI, registration), so it doesn't matter whether the page
// was open when the job ended.

import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { findLoraBase } from '../../config/lora-bases.ts';
import { AI_TOOLKIT_DIR, AI_TOOLKIT_PYTHON, COMFY_MODELS_DIR, COMFY_URLS, HF_CACHE_DIR } from './paths.ts';
import {
  MIN_TRAIN_IMAGES,
  getProject,
  imagesDir,
  listImages,
  projectDir,
  saveProject,
  writeJson,
} from './projects.ts';
import { isAlive, jobFile, readJobFile, runningLoraJob, type JobState } from './running.ts';
import { unloadOllama } from '../../../../core/queue/queue.ts';
import { buildCaptionYaml, buildTrainYaml, clampSettings, runName, CAPTION_MODEL, type TrainSettings } from './yaml.ts';
import { checkLora } from './safetensors.ts';
import { register, styleIdFor } from './registry.ts';

export class LoraError extends Error {
  status: number;
  reasons: string[];
  constructor(message: string, status = 400, reasons: string[] = []) {
    super(message);
    this.status = status;
    this.reasons = reasons;
  }
}

// ---------------------------------------------------------------------------- the GPU lock

export interface GpuStatus {
  /** True when nothing else is using the card. */
  ok: boolean;
  /** Why a job can't start right now. */
  reasons: string[];
  /** Things to know even when it can start. */
  warnings: string[];
  gpuUsedMB: number | null;
  gpuTotalMB: number | null;
}

const asked = async (url: string, ms = 1_500): Promise<unknown | null> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
};

function gpuMemory(): Promise<{ used: number; total: number } | null> {
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 4_000, windowsHide: true },
      (err, out) => {
        const [used, total] = String(out).trim().split(/\s*,\s*/).map(Number);
        resolve(err || !Number.isFinite(used) ? null : { used, total });
      },
    );
  });
}

export async function gpuStatus(): Promise<GpuStatus> {
  const reasons: string[] = [];
  const running = runningLoraJob();
  if (running) {
    reasons.push(`The LoRA project “${running.project}” is already ${running.kind === 'train' ? 'training' : 'captioning'}.`);
  }
  for (const url of COMFY_URLS) {
    const queue = (await asked(`${url}/queue`)) as { queue_running?: unknown[]; queue_pending?: unknown[] } | null;
    if (queue && (queue.queue_running?.length || queue.queue_pending?.length)) {
      reasons.push(`ComfyUI on port ${new URL(url).port} is busy making a picture. Wait for it to finish.`);
    }
  }
  const mem = await gpuMemory();
  const warnings = [
    'Training needs the whole graphics card for an hour or more. Don’t game or make pictures while it runs: it is meant to run overnight.',
  ];
  if (mem && mem.used > 6_000) {
    warnings.push(
      `${(mem.used / 1024).toFixed(1)} GB of the card’s ${(mem.total / 1024).toFixed(0)} GB is already in use by other programs. Close games and heavy apps first.`,
    );
  }
  return { ok: reasons.length === 0, reasons, warnings, gpuUsedMB: mem?.used ?? null, gpuTotalMB: mem?.total ?? null };
}

async function freeComfy(): Promise<void> {
  await Promise.all(
    COMFY_URLS.map((url) =>
      fetch(`${url}/free`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined),
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 3_000)); // a moment for the driver to let go
}

// ---------------------------------------------------------------------------- what's on this computer

// "Downloaded" means the weights are there, not just the config files (the Qwen3-VL folder has only those).
const hfCached = (repoDir: string) => {
  try {
    const snapshots = path.join(HF_CACHE_DIR, repoDir, 'snapshots');
    return fs.readdirSync(snapshots).some((s) => fs.readdirSync(path.join(snapshots, s)).some((f) => /\.safetensors$|\.bin$/.test(f)));
  } catch {
    return false;
  }
};
const comfyHas = (rel: string) => fs.existsSync(path.join(COMFY_MODELS_DIR, rel));

export interface LocalFiles {
  /** Already on this computer. */
  local: string[];
  /** Would be downloaded from Hugging Face the first time. */
  needsDownload: string[];
}

export function localFiles(baseId: string): LocalFiles {
  const parts: [string, boolean][] =
    baseId === 'qwen-image-2-1'
      ? [
          ['Qwen-Image-2.1 model (int8, from ComfyUI)', comfyHas('diffusion_models/qwen_image_2.1_int8_convrot.safetensors')],
          ['Qwen3-VL 8B text reader (from ComfyUI)', comfyHas('text_encoders/qwen3vl_8b_int8_convrot.safetensors')],
          ['Qwen-Image-2.1 VAE (from ComfyUI)', comfyHas('vae/qwen_image_2.1_vae_bf16.safetensors')],
          ['Qwen/Qwen-Image-2.1 config and tokenizer files (a few MB from Hugging Face)', hfCached('models--Qwen--Qwen-Image-2.1')],
        ]
      : [
          ['FLUX.2 Klein base 4B', hfCached('models--black-forest-labs--FLUX.2-klein-base-4B')],
          ['FLUX.2 VAE', hfCached('models--ai-toolkit--flux2_vae')],
          ['Qwen3 4B text reader', hfCached('models--Qwen--Qwen3-4B')],
        ];
  return { local: parts.filter((p) => p[1]).map((p) => p[0]), needsDownload: parts.filter((p) => !p[1]).map((p) => p[0]) };
}

/** AI Toolkit's Qwen3-VL captioner: its weights (about 9 GB) have to be on this computer already. */
export const captionerReady = () => hfCached('models--Qwen--Qwen3-VL-4B-Instruct');

/** The local vision model in Ollama that writes captions without any download. */
export const OLLAMA_CAPTION_MODEL = 'gemma4:12b';
export async function ollamaReady(): Promise<boolean> {
  const tags = (await asked('http://127.0.0.1:11434/api/tags', 2_000)) as { models?: { name: string }[] } | null;
  return Boolean(tags?.models?.some((m) => m.name === OLLAMA_CAPTION_MODEL));
}

// ---------------------------------------------------------------------------- progress

export interface Progress {
  step: number;
  total: number;
  loss: number | null;
  /** The last line the job printed, trimmed. */
  line: string;
}

const logFile = (id: string) => path.join(projectDir(id), 'job.log');

function logTail(id: string, bytes = 24_000): string {
  try {
    const fd = fs.openSync(logFile(id), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(bytes, size));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** Step and loss from the last progress-bar line, e.g. "name: 12%|##| 180/1500 [00:30<..., lr: 1.0e-04 loss: 3.2e-01]". */
export function progressOf(id: string): Progress | null {
  const lines = logTail(id)
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /\b(\d+)\/(\d+)\b/.exec(lines[i]);
    if (!m || !/\|/.test(lines[i])) continue;
    const loss = /loss:\s*([0-9.]+(?:e[+-]?\d+)?)/i.exec(lines[i]);
    return { step: Number(m[1]), total: Number(m[2]), loss: loss ? Number(loss[1]) : null, line: lines[i].slice(-200) };
  }
  return lines.length ? { step: 0, total: 0, loss: null, line: lines[lines.length - 1].slice(-200) } : null;
}

function problemFromLog(id: string): string {
  const lines = logTail(id, 8_000)
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter((l) => l && !/\|\s*\d+\/\d+/.test(l));
  const bad = lines.filter((l) => /error|exception|failed|out of memory|offline|couldn.t connect|not found/i.test(l));
  return (bad.length ? bad.slice(-2) : lines.slice(-2)).join(' ').slice(0, 500) || 'It stopped without saying why. Look at job.log in the project folder.';
}

// ---------------------------------------------------------------------------- state and finishing

function writeState(id: string, state: JobState) {
  writeJson(jobFile(id), state);
}

export interface JobView {
  state: JobState | null;
  progress: Progress | null;
}

/** The project's job, wrapping it up first if its process has ended since the last look. */
export function jobView(id: string): JobView {
  let state = readJobFile(id);
  if (state?.status === 'running' && !isAlive(state.pid)) state = finish(id, state);
  return { state, progress: state ? progressOf(id) : null };
}

function finish(id: string, state: JobState): JobState {
  const ended = { ...state, endedAt: new Date().toISOString() };
  const project = getProject(id);
  if (state.cancelled) return save(id, { ...ended, status: 'cancelled', message: 'You stopped it.' });

  if (state.kind === 'caption') {
    // Gemma captions leave the model on the card (keep_alive); free it so training can use the whole card.
    void unloadOllama({ all: true }).catch(() => undefined);
    const images = listImages(id);
    const done = images.filter((i) => i.caption).length;
    if (/Captioning complete/.test(logTail(id))) {
      return save(id, { ...ended, status: 'done', message: `Captioned ${done} of ${images.length} pictures. Check them below, then train.` });
    }
    return save(id, { ...ended, status: 'failed', message: `Captioning stopped (${done} of ${images.length} done). ${problemFromLog(id)}` });
  }

  // Training: AI Toolkit writes <name>.safetensors only when it has run every step.
  const final = path.join(projectDir(id), 'output', state.name ?? '', `${state.name}.safetensors`);
  const finishedFile = fs.existsSync(final) && fs.statSync(final).mtimeMs >= Date.parse(state.startedAt) - 1_000;
  if (!project || !finishedFile) {
    return save(id, { ...ended, status: 'failed', message: `Training stopped before it finished. ${problemFromLog(id)}` });
  }

  // The dead-LoRA check (AI Toolkit issue #1054): never hand Prism a file that does nothing.
  let check;
  try {
    check = checkLora(final);
  } catch (err) {
    return save(id, { ...ended, status: 'failed', message: `The finished file couldn’t be read: ${(err as Error).message}` });
  }
  if (check.dead) {
    return save(id, {
      ...ended,
      status: 'dead',
      message: `The training finished, but every lora_B tensor (${check.bTensors}) in the file is all zeros, so this LoRA does nothing (AI Toolkit issue #1054). It was NOT added to Prism. Try training again (a different rank sometimes helps), or use Klein for this look.`,
    });
  }

  const base = findLoraBase(project.base)!;
  const lorasDir = path.join(COMFY_MODELS_DIR, 'loras');
  fs.mkdirSync(lorasDir, { recursive: true });
  let n = 1;
  let file = `${project.id}-${base.id}-v${n}.safetensors`;
  while (fs.existsSync(path.join(lorasDir, file))) file = `${project.id}-${base.id}-v${++n}.safetensors`;
  fs.copyFileSync(final, path.join(lorasDir, file));
  register({ project: project.id, name: project.name, trigger: project.trigger, model: base.prismModel, file, strength: 1, at: new Date().toISOString() });
  return save(id, {
    ...ended,
    status: 'done',
    result: { file, style: styleIdFor(project.id) },
    message: `Done. ${check.bTensors} lora_B tensors checked, none dead. Saved to ComfyUI as ${file}; pick “${project.name} (LoRA)” in Prism’s Art style list with the ${base.name.replace(/ \(.*/, '')} model.`,
  });
}

const save = (id: string, state: JobState): JobState => {
  writeState(id, state);
  return state;
};

// ---------------------------------------------------------------------------- start and stop

/** The environment a job gets: ours without anything that looks like a secret. */
function jobEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/KEY|TOKEN|SECRET|PASSWORD|DATABASE|CREDENTIAL/i.test(key)) env[key] = value;
  }
  // Norton checks secure connections: Python needs a certificate list that includes Norton's.
  const bundle = path.join(AI_TOOLKIT_DIR, 'certs', 'ca-bundle.pem');
  if (fs.existsSync(bundle)) Object.assign(env, { SSL_CERT_FILE: bundle, REQUESTS_CA_BUNDLE: bundle });
  return { ...env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...extra } as unknown as NodeJS.ProcessEnv;
}

export interface StartOptions {
  kind: 'caption' | 'train';
  rank?: number;
  steps?: number;
  /** Caption pictures that already have a caption too. */
  recaption?: boolean;
  /** Who writes the captions: Ollama's vision model (default, already here) or AI Toolkit's Qwen3-VL (needs a download). */
  engine?: 'ollama' | 'qwen3vl';
  /** Let this run download what's missing from Hugging Face. Off = the job can't go online at all. */
  allowDownload?: boolean;
}

export async function startJob(id: string, opts: StartOptions): Promise<JobState> {
  const project = getProject(id);
  if (!project) throw new LoraError('That project doesn’t exist.', 404);
  const base = findLoraBase(project.base);
  if (!base?.enabled) throw new LoraError('This base model isn’t available.');
  if (!fs.existsSync(AI_TOOLKIT_PYTHON)) throw new LoraError(`AI Toolkit isn’t installed in ${AI_TOOLKIT_DIR}.`, 500);

  const images = listImages(id);
  if (opts.kind === 'caption') {
    if (!images.length) throw new LoraError('Upload some pictures first.');
    if (opts.engine === 'qwen3vl') {
      if (!captionerReady() && !opts.allowDownload) {
        throw new LoraError('AI Toolkit’s Qwen3-VL captioner needs its model files, which aren’t on this computer. Nothing was downloaded.', 409, ['Qwen/Qwen3-VL-4B-Instruct weights (about 9 GB from Hugging Face)']);
      }
    } else if (!(await ollamaReady())) {
      throw new LoraError(`Ollama isn’t running, or doesn’t have ${OLLAMA_CAPTION_MODEL}. Start Ollama and try again.`);
    }
  } else {
    if (images.length < MIN_TRAIN_IMAGES) throw new LoraError(`Upload at least ${MIN_TRAIN_IMAGES} pictures (you have ${images.length}).`);
    const missing = images.filter((i) => !i.caption).length;
    if (missing) throw new LoraError(`${missing} picture${missing === 1 ? ' has' : 's have'} no caption yet. Caption them first.`);
  }

  const files = localFiles(base.id);
  if (opts.kind === 'train' && files.needsDownload.length && !opts.allowDownload) {
    throw new LoraError('Training this base needs files that aren’t on this computer yet. Nothing was downloaded.', 409, files.needsDownload);
  }

  const lock = await gpuStatus();
  if (!lock.ok) throw new LoraError('The graphics card is busy.', 409, lock.reasons);
  await freeComfy();
  // Training needs the whole card: drop Ollama models the same way a Prism job does (core/queue/queue.ts).
  if (opts.kind === 'train') await unloadOllama({ all: true }).catch(() => undefined);

  const settings: TrainSettings = clampSettings(project.base, { rank: opts.rank, steps: opts.steps });
  const dir = projectDir(id);
  const yamlPath = path.join(dir, opts.kind === 'train' ? 'train.yaml' : 'caption.yaml');
  const ollama = opts.kind === 'caption' && opts.engine !== 'qwen3vl';
  if (!ollama) {
    fs.writeFileSync(yamlPath, opts.kind === 'train' ? buildTrainYaml(project, settings) : buildCaptionYaml(project, Boolean(opts.recaption)));
  }
  if (opts.kind === 'train') saveProject({ ...project, ...settings });

  const allowDownload = !ollama && Boolean(opts.allowDownload);
  const env = jobEnv({
    ...(allowDownload ? {} : { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }),
    // Qwen finds its Comfy-Org files in ComfyUI's models folder instead of downloading its own copy.
    ...(opts.kind === 'train' && project.base === 'qwen-image-2-1' ? { MODELS_PATH: COMFY_MODELS_DIR } : {}),
  });
  const log = fs.openSync(logFile(id), 'w');
  const args = ollama
    ? [path.join(process.cwd(), 'features', 'prism', 'server', 'lora', 'ollama_caption.py'), imagesDir(id), opts.recaption ? '1' : '0', OLLAMA_CAPTION_MODEL]
    : ['run.py', yamlPath];
  const child = spawn(AI_TOOLKIT_PYTHON, args, {
    cwd: AI_TOOLKIT_DIR,
    env,
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
  });
  child.on('error', (err) => console.warn(`LoRA job for ${id} wouldn’t start: ${err.message}`));
  child.unref();
  if (!child.pid) throw new LoraError('The job wouldn’t start. Look at job.log in the project folder.', 500);

  const state: JobState = {
    kind: opts.kind,
    status: 'running',
    pid: child.pid,
    startedAt: new Date().toISOString(),
    name: opts.kind === 'train' ? runName(project) : `caption_${id}`,
    steps: opts.kind === 'train' ? settings.steps : images.length,
    rank: opts.kind === 'train' ? settings.rank : undefined,
    allowDownload,
  };
  writeState(id, state);
  return state;
}

export function cancelJob(id: string): JobState {
  const state = readJobFile(id);
  if (!state || state.status !== 'running') throw new LoraError('Nothing is running for this project.');
  if (isAlive(state.pid)) {
    // /T also ends the Python helpers it started.
    execFile('taskkill', ['/PID', String(state.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
  }
  if (state.kind === 'caption') void unloadOllama({ all: true }).catch(() => undefined);
  return save(id, { ...state, status: 'cancelled', cancelled: true, endedAt: new Date().toISOString(), message: 'You stopped it.' });
}
