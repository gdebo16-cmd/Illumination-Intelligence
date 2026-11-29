// features/aria/server/sounds.ts - Aria's sounds: making them, and keeping them.
//
// A sound is made the way Prism makes a video (features/prism/server/videos.ts):
//   1. startSound() writes a row with status 'working' and answers right away;
//   2. the job waits its turn for the graphics card (core/queue/queue.ts), then ComfyUI makes the
//      sound from the recipe in sound-workflow.json (ComfyUI's own Stable Audio 3 template, written
//      in the form the app sends), and the .mp3 is saved in apps/suite/data/aria/;
//   3. the row is marked 'done' (or 'failed' with a reason). The page checks until then.
// The job does not depend on the page, so closing the app changes nothing.
//
// The recipe's numbered boxes: 1 loads the model, 2 the text reader, 3 is the description,
// 4 an empty "what to avoid", 5 the length, 6 the sampler (seed), 7 turns the result into sound,
// 8 saves it.

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '@/core/db/db';
import { gpuQueue } from '@/core/queue/queue';
import type { GpuWorker } from '@/core/queue/gpu-workers';
import { freeMemory, modelFiles, order, pickUp, ranOutOfMemory, waitFor, type Workflow } from '@/core/queue/gpu/comfy-client';
import { PROMPT_LIMIT, cleanSeconds, findSoundKind, type SoundKindId } from '@/features/aria/config';
import recipe from './sound-workflow.json';

const SOUND_DIR = path.join(process.cwd(), 'data', 'aria');
const soundPath = (id: string) => path.join(SOUND_DIR, `${id}.mp3`);
const BOX = { prompt: '3', length: '5', sampler: '6', save: '8' };
// About how much graphics-card memory the model takes, for the queue's choice of machine.
const VRAM_GB = 10;
// A sound still 'working' after this long is given up on (it can wait behind a video).
const GIVE_UP_MINUTES = 30;

export interface AriaSound {
  id: string;
  prompt: string;
  kind: SoundKindId;
  /** How long the clip is, in seconds. */
  seconds: number;
  seed: number;
  status: 'working' | 'done' | 'failed';
  error: string | null;
  /** How long it took to make, in seconds. */
  took: number | null;
  createdAt: string;
  /** Where the browser loads the sound from (once it's done). */
  url: string | null;
}
type Row = Omit<AriaSound, 'url'>;
const withUrl = (row: Row): AriaSound => ({ ...row, url: row.status === 'done' ? `/api/aria/sounds/${row.id}` : null });
const COLUMNS = 'id, prompt, kind, seconds, seed, status, error, took, createdAt';

// The table is made the first time it is needed, not when this file loads (`next build` loads every
// route in many workers at once; the same reason as features/eclipse/server/figures.ts).
const g = globalThis as unknown as { ariaSoundsReady?: boolean };
function ready(): void {
  if (g.ariaSoundsReady) return;
  fs.mkdirSync(SOUND_DIR, { recursive: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS AriaSound (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'effect',
      seconds INTEGER NOT NULL,
      seed INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'working',
      error TEXT,
      took REAL,
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_aria_sound_user ON AriaSound (user_id, createdAt);
  `);
  g.ariaSoundsReady = true;
}

/** The recipe with this sound's description, length and seed written in. */
function buildWorkflow(prompt: string, seconds: number, seed: number): Workflow {
  const workflow = structuredClone(recipe) as unknown as Workflow;
  workflow[BOX.prompt].inputs.text = prompt;
  workflow[BOX.length].inputs.seconds = seconds;
  workflow[BOX.sampler].inputs.seed = seed;
  return workflow;
}

/** Every model file the recipe loads, for the queue to check a machine has them. */
export const soundModelFiles = (): string[] => modelFiles(recipe as unknown as Workflow);

/** Make the sound on one machine's ComfyUI and hand back the .mp3. */
async function makeSound(worker: GpuWorker, prompt: string, seconds: number, seed: number): Promise<Buffer> {
  const run = async () => {
    const ticket = await order(worker.url, buildWorkflow(prompt, seconds, seed));
    // A long clip takes a while, and the model may have to load first.
    return pickUp(worker.url, await waitFor(worker.url, ticket, BOX.save, 15 * 60), 60_000);
  };
  try {
    return await run();
  } catch (err) {
    if (!ranOutOfMemory(err)) throw err;
    // Windows had no memory left to load the model: ask ComfyUI to let go of the others, and try once more.
    await freeMemory(worker.url);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return run();
  }
}

const friendly = (err: unknown): string => {
  const message = (err as Error)?.message ?? 'Something went wrong.';
  if (/fetch failed|ECONNREFUSED/i.test(message)) return 'Aria can’t make sound right now: ComfyUI isn’t running.';
  if (/not in \[|value_not_in_list|stable_audio_3|t5gemma/i.test(message)) return 'The sound model isn’t in ComfyUI’s models folder yet.';
  return message.slice(0, 300);
};

export interface StartSound {
  prompt?: unknown;
  kind?: unknown;
  seconds?: unknown;
  priority?: 'high' | 'low';
}

/** Start making a sound. Answers right away with the 'working' row; the sound is made in the background. */
export function startSound(userId: string, options: StartSound): AriaSound {
  ready();
  const prompt = (typeof options.prompt === 'string' ? options.prompt.replace(/\s+/g, ' ').trim() : '').slice(0, PROMPT_LIMIT);
  if (!prompt) throw new Error('Describe the sound first.');
  const kind = findSoundKind(options.kind);
  const seconds = cleanSeconds(options.seconds, kind.seconds);
  const id = crypto.randomUUID();
  const seed = Math.floor(Math.random() * 2 ** 31);
  const createdAt = new Date().toISOString();
  db.prepare('INSERT INTO AriaSound (id, user_id, prompt, kind, seconds, seed, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, userId, prompt, kind.id, seconds, seed, 'working', createdAt,
  );

  const started = Date.now();
  // Not awaited on purpose: this keeps going after the page gets its answer.
  void gpuQueue
    .add((worker) => makeSound(worker, prompt, seconds, seed), options.priority ?? 'high', 'comfy', {
      userId,
      needs: { label: 'Stable Audio 3 sound', vramGB: VRAM_GB, files: soundModelFiles() },
    })
    .then((mp3) => {
      fs.writeFileSync(soundPath(id), mp3);
      db.prepare("UPDATE AriaSound SET status = 'done', took = ? WHERE id = ?").run((Date.now() - started) / 1000, id);
    })
    .catch((err) => {
      console.error('Aria: a sound failed', err);
      db.prepare("UPDATE AriaSound SET status = 'failed', error = ? WHERE id = ?").run(friendly(err), id);
    });

  return withUrl({ id, prompt, kind: kind.id, seconds, seed, status: 'working', error: null, took: null, createdAt });
}

/** A profile's sounds, newest first. */
export function listSounds(userId: string, limit = 60): AriaSound[] {
  ready();
  // Anything stuck 'working' for too long was interrupted (a restart): say so instead of spinning forever.
  const cutoff = new Date(Date.now() - GIVE_UP_MINUTES * 60_000).toISOString();
  db.prepare("UPDATE AriaSound SET status = 'failed', error = 'This sound was interrupted. Please try again.' WHERE user_id = ? AND status = 'working' AND createdAt < ?").run(userId, cutoff);
  return (db.prepare(`SELECT ${COLUMNS} FROM AriaSound WHERE user_id = ? ORDER BY createdAt DESC LIMIT ?`).all(userId, limit) as unknown as Row[]).map(withUrl);
}

export function getSound(userId: string, id: string): AriaSound | null {
  ready();
  const row = db.prepare(`SELECT ${COLUMNS} FROM AriaSound WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as Row | undefined;
  return row ? withUrl(row) : null;
}

/** The .mp3, only if the sound belongs to this profile and is finished. */
export function readSound(userId: string, id: string): Buffer | null {
  if (!getSound(userId, id)) return null;
  const file = soundPath(id);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

export function deleteSound(userId: string, id: string): 'deleted' | 'working' | 'missing' {
  const sound = getSound(userId, id);
  if (!sound) return 'missing';
  if (sound.status === 'working') return 'working';
  db.prepare('DELETE FROM AriaSound WHERE id = ? AND user_id = ?').run(id, userId);
  fs.rmSync(soundPath(id), { force: true });
  return 'deleted';
}

/** Wait for a sound to finish (for a Flicker's tool, which hands back the finished thing). */
export async function waitForSound(userId: string, id: string, timeoutSeconds = 20 * 60): Promise<AriaSound> {
  const giveUpAt = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const sound = getSound(userId, id);
    if (!sound) throw new Error('That sound wasn’t found.');
    if (sound.status !== 'working') return sound;
    if (Date.now() > giveUpAt) throw new Error('The sound is taking too long. It may still finish: look in Aria.');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}
