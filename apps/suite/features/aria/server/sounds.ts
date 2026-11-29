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
//
// "Expand my description" adds three more boxes in front (ComfyUI's template does the same): 9 loads
// a small language model (Qwen), 10 has it rewrite the short description into a detailed one, using
// the instructions in sound-prompts.json (taken from that template), and 11 shows what it wrote so
// the app can keep it. Box 3 then reads its description from box 10.
//
// A song (kind 'song') uses a different model, ACE-Step 1.5, and its own recipe, song-workflow.json
// (ComfyUI's template again). The boxes keep the same numbers: 3 takes the style, the lyrics, the speed
// and the key; 5 the length; 6 the seed; 8 saves. A song is never "expanded": its style is used as written.
//
// Sound for a video (kind 'video') uses a third model, MMAudio, which comes from an add-on to ComfyUI
// (kijai/ComfyUI-MMAudio). Its recipe, video-sound-workflow.json: 1 loads the video, 2 takes its frames,
// 3 and 4 load the model (as "bf16": the add-on's "fp16" setting fills all 16 GB of the graphics card and
// takes minutes; bf16 takes seconds and 6 GB, measured 2026-11-29), 5 shrinks the frames (the add-on copies
// every frame it is given onto the graphics card, and the model only looks at small versions anyway), 6 watches the frames and makes the sound, 8 saves the .mp3, 9 and 10 put the
// sound on the video and save that as an .mp4. The video is any video in the asset index (one of Prism's).
//
// A song can be sung with the sound of a voice: your own recording (voices.ts) or one of the ready-made
// singers (SINGERS in config.ts; their clips are in ./singers/). Three boxes are added to the song
// recipe: 11 loads the clip, 12 turns it into the model's own form, and 13 is our own small add-on,
// "Aria: Sing With This Voice" (./comfy-node/aria_voice.py, copied into ComfyUI's custom_nodes folder).
// It gives the model the clip as the SOUND of the voice only; the sampler then takes its model from 13.
// (ComfyUI's own "Set Reference Audio" box was used first, and made a cover: with it ComfyUI drops the
// song's plan and follows the clip's tune, so every song came out as the recording, sung again.)
//
// Music can also be made with the song model (the Music kind's "Song model" choice): the song recipe
// with no words, "[instrumental]", and the description as the style.

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '@/core/db/db';
import { gpuQueue } from '@/core/queue/queue';
import type { GpuWorker } from '@/core/queue/gpu-workers';
import { assetFiles, getAsset } from '@/core/assets/assets';
import { askSafely, freeMemory, modelFiles, order, pickUp, ranOutOfMemory, uploadAudio, uploadVideo, waitFor, type History, type Workflow } from '@/core/queue/gpu/comfy-client';
import { LYRICS_LIMIT, PROMPT_LIMIT, cleanSeconds, findMusicMaker, findSinger, findSoundQuality, findSongMood, findSongSpeed, findSoundKind, maxSecondsFor, VIDEO_MAX_SECONDS, type SingerId, type SoundKindId } from '@/features/aria/config';
import recipe from './sound-workflow.json';
import songRecipe from './song-workflow.json';
import videoRecipe from './video-sound-workflow.json';
import rewriting from './sound-prompts.json';
import { checkVoice, readVoice } from './voices';
import { cutMp3, mp3Seconds } from './mp3-cut';

const SOUND_DIR = path.join(process.cwd(), 'data', 'aria');
const soundPath = (id: string) => path.join(SOUND_DIR, `${id}.mp3`);
const videoPath = (id: string) => path.join(SOUND_DIR, `${id}.mp4`);
const BOX = { prompt: '3', length: '5', sampler: '6', save: '8', reader: '9', rewrite: '10', rewritten: '11' };
// The boxes a song gets when it is sung with a recorded voice.
const VOICE_BOX = { load: '11', encode: '12', attach: '13' };
/** Our add-on box that sings with a clip's voice (./comfy-node/aria_voice.py). */
const VOICE_NODE = 'AriaVoiceTimbre';
const SINGER_DIR = path.join(process.cwd(), 'features', 'aria', 'server', 'singers');
/** A ready-made singer's clip, or null when the file isn't there. */
export function readSinger(id: SingerId): Buffer | null {
  const file = path.join(SINGER_DIR, `${id}.mp3`);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}
// The boxes of the video recipe.
const VIDEO_BOX = { video: '1', sampler: '6', save: '8', saveVideo: '10' };
const REWRITER_FILE = 'qwen3.5_2b_bf16.safetensors';
// "Best" quality: the full sound model instead of the quick one, with the settings of ComfyUI's own
// template for it (audio_stable_audio_3_medium_base): 50 passes, and the description followed harder.
const BEST = { file: 'stable_audio_3_medium_base.safetensors', steps: 50, cfg: 7 };
// Which of the template's instruction texts suits each kind of sound.
const INSTRUCTIONS: Record<SoundKindId, keyof typeof rewriting> = { effect: 'SFX', ambience: 'SFX', music: 'Music', song: 'Music', video: 'SFX' };
// The keys a song may be written in. Which one is picked by the seed, so the same seed gives the same song.
const KEYS = {
  bright: ['C major', 'G major', 'D major', 'A major', 'F major', 'E major'],
  dark: ['A minor', 'E minor', 'D minor', 'C minor', 'G minor', 'B minor'],
};
// What the song model reads as "no singing".
const NO_LYRICS = '[instrumental]';
// About how much graphics-card memory the model takes, for the queue's choice of machine.
const VRAM_GB = 10;
// A sound still 'working' after this long is given up on. Generous, because it can wait behind videos.
const GIVE_UP_MINUTES = 90;

/** Is the server process that started a sound still running? (The same check as features/eclipse/server/figures.ts.) */
function stillRunning(pid: number | null): boolean {
  if (!pid) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0); // signal 0 sends nothing: it only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface AriaSound {
  id: string;
  prompt: string;
  kind: SoundKindId;
  /** How long the clip is, in seconds. */
  seconds: number;
  seed: number;
  status: 'working' | 'done' | 'failed';
  error: string | null;
  /** What "Expand my description" turned the description into. Null when it wasn't used. */
  expandedPrompt: string | null;
  /** A song's words. Null for anything that isn't a song, or a song without singing. */
  lyrics: string | null;
  /** A song's speed in beats a minute, and its key. Null for anything that isn't a song. */
  bpm: number | null;
  keyscale: string | null;
  /** Sound for a video: the asset id of the video it was made for. Null otherwise. */
  sourceId: string | null;
  /** A song sung with the sound of a recorded voice, or of a ready-made singer. */
  withVoice: boolean;
  /** Which ready-made singer sang it (SINGERS in config.ts). Null for your own voice or the model's. */
  singer: string | null;
  /** Music made with the song model instead of the sound model. */
  songModel: boolean;
  /** 'best' when it was made with the full sound model. Null for the quick one, and for songs and videos. */
  quality: string | null;
  /** A name given to it afterwards (by you or a Flicker). Null while it goes by its description. */
  title: string | null;
  /** A trimmed copy: the sound it was cut from. Null for every other sound. */
  trimOf: string | null;
  /** How long it took to make, in seconds. */
  took: number | null;
  createdAt: string;
  /** Where the browser loads the sound from (once it's done). */
  url: string | null;
  /** Sound for a video: where the browser loads the video WITH the sound from. */
  videoUrl: string | null;
}
type Row = Omit<AriaSound, 'url' | 'videoUrl' | 'withVoice' | 'songModel'> & { hasVideo?: number | null; withVoice?: number | boolean | null; songModel?: number | boolean | null };
const withUrl = ({ hasVideo, withVoice, songModel, ...row }: Row): AriaSound => ({
  ...row,
  withVoice: Boolean(withVoice),
  songModel: Boolean(songModel),
  url: row.status === 'done' ? `/api/aria/sounds/${row.id}` : null,
  videoUrl: row.status === 'done' && hasVideo ? `/api/aria/sounds/${row.id}?video=1` : null,
});
const COLUMNS = 'id, prompt, kind, seconds, seed, status, error, took, createdAt, expanded_prompt AS expandedPrompt, lyrics, bpm, keyscale, source_id AS sourceId, has_video AS hasVideo, with_voice AS withVoice, singer, song_model AS songModel, quality, title, trim_of AS trimOf';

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
  // Added with "Expand my description".
  const columns = (db.prepare('PRAGMA table_info(AriaSound)').all() as { name: string }[]).map((c) => c.name);
  if (!columns.includes('expanded_prompt')) db.exec('ALTER TABLE AriaSound ADD COLUMN expanded_prompt TEXT');
  // Added with songs.
  if (!columns.includes('lyrics')) db.exec('ALTER TABLE AriaSound ADD COLUMN lyrics TEXT');
  if (!columns.includes('bpm')) db.exec('ALTER TABLE AriaSound ADD COLUMN bpm INTEGER');
  if (!columns.includes('keyscale')) db.exec('ALTER TABLE AriaSound ADD COLUMN keyscale TEXT');
  // Added with sound for a video.
  if (!columns.includes('source_id')) db.exec('ALTER TABLE AriaSound ADD COLUMN source_id TEXT');
  if (!columns.includes('has_video')) db.exec('ALTER TABLE AriaSound ADD COLUMN has_video INTEGER');
  // Added with songs sung in a recorded voice.
  if (!columns.includes('with_voice')) db.exec('ALTER TABLE AriaSound ADD COLUMN with_voice INTEGER');
  // Added with the ready-made singers, and music made with the song model.
  if (!columns.includes('singer')) db.exec('ALTER TABLE AriaSound ADD COLUMN singer TEXT');
  if (!columns.includes('song_model')) db.exec('ALTER TABLE AriaSound ADD COLUMN song_model INTEGER');
  // Added with the Best quality choice.
  if (!columns.includes('quality')) db.exec('ALTER TABLE AriaSound ADD COLUMN quality TEXT');
  // Added with renaming and trimming.
  if (!columns.includes('title')) db.exec('ALTER TABLE AriaSound ADD COLUMN title TEXT');
  if (!columns.includes('trim_of')) db.exec('ALTER TABLE AriaSound ADD COLUMN trim_of TEXT');
  // Which server process started each sound. The line for the graphics card lives in that process's
  // memory, so a sound whose server has stopped will never finish: say so at once. A sound the OTHER
  // server (dev or live) is still making is left alone.
  if (!columns.includes('owner_pid')) db.exec('ALTER TABLE AriaSound ADD COLUMN owner_pid INTEGER');
  const interrupted = db.prepare("UPDATE AriaSound SET status = 'failed', error = 'This sound was interrupted when the server restarted. Please try again.' WHERE id = ? AND status = 'working'");
  for (const row of db.prepare("SELECT id, owner_pid AS pid FROM AriaSound WHERE status = 'working'").all() as { id: string; pid: number | null }[]) {
    if (!stillRunning(row.pid)) interrupted.run(row.id);
  }
  g.ariaSoundsReady = true;
}

interface Job {
  prompt: string;
  kind: SoundKindId;
  seconds: number;
  seed: number;
  /** Have the small language model rewrite the description into a detailed one first. */
  expand: boolean;
  /** Only for a song. */
  lyrics: string | null;
  bpm: number | null;
  keyscale: string | null;
  /** Only for sound for a video: the video file. */
  video: Buffer | null;
  /** Only for a song: the clip of the voice to sing with (your recording is a .wav, a ready-made singer an .mp3). */
  voice: { data: Buffer; ending: 'wav' | 'mp3' } | null;
  /** Made with the song model: every song, and music when the "Song model" was chosen. */
  songModel: boolean;
  /** Made with the full sound model (BEST) instead of the quick one. */
  best: boolean;
}

/** How long an .mp4 runs, in seconds, read from its header (the "mvhd" box). Null when it can't be read. */
function mp4Seconds(data: Buffer): number | null {
  const at = data.indexOf('mvhd', 0, 'latin1');
  if (at < 0 || at + 36 > data.length) return null;
  // Version 1 of the box writes its dates and its length as 8-byte numbers; version 0 as 4-byte ones.
  const [perSecond, length] = data[at + 4] === 1 ? [data.readUInt32BE(at + 24), Number(data.readBigUInt64BE(at + 28))] : [data.readUInt32BE(at + 16), data.readUInt32BE(at + 20)];
  return perSecond > 0 && length > 0 ? length / perSecond : null;
}

/** The video recipe with this video, description, length and seed written in. */
function buildVideoWorkflow(job: Job, fileName: string): Workflow {
  const workflow = structuredClone(videoRecipe) as unknown as Workflow;
  workflow[VIDEO_BOX.video].inputs.file = fileName;
  Object.assign(workflow[VIDEO_BOX.sampler].inputs, { prompt: job.prompt, duration: job.seconds, seed: job.seed });
  return workflow;
}

/** The recipe with this sound's description, length and seed written in. */
function buildWorkflow(job: Job, voiceFile?: string): Workflow {
  if (job.songModel) {
    const song = structuredClone(songRecipe) as unknown as Workflow;
    Object.assign(song[BOX.prompt].inputs, {
      // Music without singing: saying so in the style as well keeps a voice from slipping in.
      tags: job.kind === 'song' ? job.prompt : `${job.prompt}, instrumental, no vocals`,
      lyrics: job.lyrics ?? NO_LYRICS,
      seed: job.seed,
      bpm: job.bpm ?? 110,
      duration: job.seconds,
      keyscale: job.keyscale ?? KEYS.bright[0],
    });
    song[BOX.length].inputs.seconds = job.seconds;
    song[BOX.sampler].inputs.seed = job.seed;
    if (voiceFile) {
      song[VOICE_BOX.load] = { class_type: 'LoadAudio', inputs: { audio: voiceFile } };
      song[VOICE_BOX.encode] = { class_type: 'VAEEncodeAudio', inputs: { audio: [VOICE_BOX.load, 0], vae: ['1', 2] } };
      // Box 2 is the model as the sampler normally gets it; our box hands on a copy that sings with the clip's voice.
      song[VOICE_BOX.attach] = { class_type: VOICE_NODE, inputs: { model: ['2', 0], voice: [VOICE_BOX.encode, 0] } };
      song[BOX.sampler].inputs.model = [VOICE_BOX.attach, 0];
    }
    return song;
  }
  const workflow = structuredClone(recipe) as unknown as Workflow;
  workflow[BOX.prompt].inputs.text = job.prompt;
  workflow[BOX.length].inputs.seconds = job.seconds;
  workflow[BOX.sampler].inputs.seed = job.seed;
  if (job.best) {
    workflow['1'].inputs.ckpt_name = BEST.file;
    Object.assign(workflow[BOX.sampler].inputs, { steps: BEST.steps, cfg: BEST.cfg });
  }
  if (job.expand) {
    workflow[BOX.reader] = { class_type: 'CLIPLoader', inputs: { clip_name: REWRITER_FILE, type: 'stable_diffusion', device: 'default' } };
    workflow[BOX.rewrite] = {
      class_type: 'TextGenerate',
      inputs: {
        clip: [BOX.reader, 0],
        // The template's own wording: the instructions, then the idea and the length.
        prompt: `${rewriting[INSTRUCTIONS[job.kind]]}\n\nInput: ${job.prompt}\nTarget audio length: ${job.seconds} seconds.\nOutput:`,
        max_length: 256,
        sampling_mode: 'on',
        'sampling_mode.temperature': 0.7,
        'sampling_mode.top_k': 64,
        'sampling_mode.top_p': 0.95,
        'sampling_mode.min_p': 0.05,
        'sampling_mode.repetition_penalty': 1.05,
        'sampling_mode.seed': job.seed,
        thinking: false,
        use_default_template: true,
      },
    };
    workflow[BOX.rewritten] = { class_type: 'PreviewAny', inputs: { source: [BOX.rewrite, 0] } };
    workflow[BOX.prompt].inputs.text = [BOX.rewrite, 0];
  }
  return workflow;
}

/** Every model file a sound needs, for the queue to check a machine has them. */
export const soundModelFiles = (expand = false, best = false): string[] => [
  ...modelFiles(recipe as unknown as Workflow).map((file) => (best && file === recipe['1'].inputs.ckpt_name ? BEST.file : file)),
  ...(expand ? [REWRITER_FILE] : []),
];
export const songModelFiles = (): string[] => modelFiles(songRecipe as unknown as Workflow);
export const videoSoundModelFiles = (): string[] => modelFiles(videoRecipe as unknown as Workflow);

/** Make the sound on one machine's ComfyUI. Hands back the .mp3, and the rewritten description when there is one. */
async function makeSound(worker: GpuWorker, job: Job): Promise<{ mp3: Buffer; expanded: string | null; mp4?: Buffer }> {
  const run = async () => {
    if (job.video) {
      // The add-on does not ask ComfyUI for room, so models left on the graphics card (Prism's) are cleared first.
      await freeMemory(worker.url).catch(() => {});
      const ticket = await order(worker.url, buildVideoWorkflow(job, await uploadVideo(worker.url, job.video)));
      // Both Save boxes are done when the ticket is: first the sound alone, then the video with the sound on it.
      const mp3 = await pickUp(worker.url, await waitFor(worker.url, ticket, VIDEO_BOX.save, 15 * 60), 60_000);
      const mp4 = await pickUp(worker.url, await waitFor(worker.url, ticket, VIDEO_BOX.saveVideo, 60), 120_000);
      return { mp3, expanded: null, mp4 };
    }
    const ticket = await order(worker.url, buildWorkflow(job, job.voice ? await uploadAudio(worker.url, job.voice.data, job.voice.ending) : undefined));
    // A long clip takes a while, and the model may have to load first.
    const mp3 = await pickUp(worker.url, await waitFor(worker.url, ticket, BOX.save, 15 * 60), 60_000);
    let expanded: string | null = null;
    if (job.expand && !job.songModel) {
      // What box 11 showed: the description as rewritten. Losing it is no reason to lose the sound.
      const history = await askSafely(`${worker.url}/history/${ticket}`, 10_000, 'reading the expanded description', async (res) => (await res.json()) as History).catch(() => null);
      expanded = history?.[ticket]?.outputs?.[BOX.rewritten]?.text?.[0]?.trim() || null;
    }
    return { mp3, expanded };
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
  if (message.includes(REWRITER_FILE)) return 'The helper that expands descriptions isn’t in ComfyUI yet. Untick “Expand my description” and try again.';
  if (/MMAudio\w* does not exist|MMAudio\w*'? not found|mmaudio_\w+\.safetensors|DFN5B/i.test(message)) return 'Sound for a video needs an add-on and its model files in ComfyUI, and they aren’t there yet.';
  if (message.includes(VOICE_NODE)) return 'Singing with a chosen voice needs Aria’s small add-on in ComfyUI (aria_voice.py in its custom_nodes folder), and it isn’t there yet.';
  if (message.includes(BEST.file)) return 'The full sound model for Best quality isn’t in ComfyUI’s models folder yet. Choose Fast, or add the file.';
  if (/ace_step/i.test(message)) return 'The song model isn’t in ComfyUI’s models folder yet.';
  if (/not in \[|value_not_in_list|stable_audio_3|t5gemma|isn’t downloaded/i.test(message)) return 'The sound model isn’t in ComfyUI’s models folder yet.';
  return message.slice(0, 300);
};

export interface StartSound {
  prompt?: unknown;
  kind?: unknown;
  seconds?: unknown;
  /** Rewrite the description into a detailed one first. On unless set to false. */
  expand?: unknown;
  /** For a song: its words (leave out for no singing), its speed (slow, medium, fast) and its mood (bright, dark). */
  lyrics?: unknown;
  speed?: unknown;
  mood?: unknown;
  /** For sound for a video: the asset id of the video. The length then comes from the video. */
  video?: unknown;
  /** For a song: 'saved' sings with the profile's saved voice; 'fresh' with the recording in voiceData (a .wav, base64); 'singer' with the ready-made singer named in `singer`. */
  voice?: unknown;
  voiceData?: unknown;
  singer?: unknown;
  /** For music: 'song' makes it with the song model (no singing) instead of the sound model. */
  maker?: unknown;
  /** 'best' uses the full sound model (slower, cleaner). Not for songs, the song model, or sound for a video. */
  quality?: unknown;
  priority?: 'high' | 'low';
}

/** Start making a sound. Answers right away with the 'working' row; the sound is made in the background. */
export function startSound(userId: string, options: StartSound): AriaSound {
  ready();
  const prompt = (typeof options.prompt === 'string' ? options.prompt.replace(/\s+/g, ' ').trim() : '').slice(0, PROMPT_LIMIT);
  const kind = findSoundKind(options.kind);
  const isSong = kind.id === 'song';
  const forVideo = kind.id === 'video';
  // Sound for a video: find the video in the asset index, and take the length from the file.
  let video: Buffer | null = null;
  let sourceId: string | null = null;
  let videoTitle = '';
  if (forVideo) {
    sourceId = typeof options.video === 'string' ? options.video : '';
    const asset = sourceId ? getAsset(userId, sourceId) : null;
    if (!asset || asset.type !== 'video') throw new Error('Pick one of your videos first.');
    video = (asset.status === 'done' && assetFiles(userId, sourceId)?.original()?.data) || null;
    if (!video) throw new Error('That video isn’t finished yet, or its file is missing.');
    videoTitle = asset.title;
  }
  if (!prompt && !forVideo) throw new Error(isSong ? 'Describe the style of the song first.' : 'Describe the sound first.');
  const seconds = video
    ? Math.min(VIDEO_MAX_SECONDS, Math.max(1, Math.round((mp4Seconds(video) ?? kind.seconds) * 100) / 100))
    : cleanSeconds(options.seconds, kind.seconds, maxSecondsFor(kind.id));
  // Made with the song model: every song, and music when that was chosen.
  const songModel = isSong || (kind.id === 'music' && findMusicMaker(options.maker).id === 'song');
  const expand = !songModel && !forVideo && options.expand !== false;
  const best = !songModel && !forVideo && findSoundQuality(options.quality).id === 'best';
  // A song may be sung with a chosen voice: your saved one, one recorded just for this song, or a ready-made singer.
  let voice: Job['voice'] = null;
  let singer: SingerId | null = null;
  if (isSong && options.voice === 'saved') {
    const saved = readVoice(userId);
    if (!saved) throw new Error('You have no saved voice yet. Record one in Aria first.');
    voice = { data: saved, ending: 'wav' };
  } else if (isSong && options.voice === 'fresh') {
    if (typeof options.voiceData !== 'string' || !options.voiceData) throw new Error('Record your voice first.');
    voice = { data: checkVoice(Buffer.from(options.voiceData, 'base64')), ending: 'wav' };
  } else if (isSong && options.voice === 'singer') {
    singer = findSinger(options.singer)?.id ?? null;
    const clip = singer && readSinger(singer);
    if (!clip) throw new Error('That singer wasn’t found. Pick another one.');
    voice = { data: clip, ending: 'mp3' };
  }
  // What the list shows when nothing was described: which video it is for.
  const shown = prompt || `Sound for “${videoTitle.slice(0, 80) || 'a video'}”`;
  // Lyrics keep their lines (a line is a sung line), but not runs of empty ones.
  const lyrics = isSong && typeof options.lyrics === 'string' ? options.lyrics.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, LYRICS_LIMIT) || null : null;
  const id = crypto.randomUUID();
  const seed = Math.floor(Math.random() * 2 ** 31);
  const bpm = songModel ? findSongSpeed(options.speed).bpm : null;
  const keys = KEYS[findSongMood(options.mood).id];
  const keyscale = songModel ? keys[seed % keys.length] : null;
  const createdAt = new Date().toISOString();
  db.prepare('INSERT INTO AriaSound (id, user_id, prompt, kind, seconds, seed, status, createdAt, owner_pid, lyrics, bpm, keyscale, source_id, with_voice, singer, song_model, quality) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, userId, shown, kind.id, Math.round(seconds), seed, 'working', createdAt, process.pid, lyrics, bpm, keyscale, sourceId, voice ? 1 : null, singer, songModel && !isSong ? 1 : null, best ? 'best' : null,
  );

  const started = Date.now();
  // Not awaited on purpose: this keeps going after the page gets its answer.
  void gpuQueue
    .add((worker) => makeSound(worker, { prompt, kind: kind.id, seconds, seed, expand, lyrics, bpm, keyscale, video, voice, songModel, best }), options.priority ?? 'high', 'comfy', {
      userId,
      needs: forVideo
        ? { label: 'MMAudio sound for a video', vramGB: VRAM_GB, files: videoSoundModelFiles() }
        : songModel
        ? { label: isSong ? 'ACE-Step song' : 'ACE-Step music', vramGB: VRAM_GB, files: songModelFiles(), ...(voice ? { boxes: [VOICE_NODE] } : {}) }
        : { label: best ? 'Stable Audio 3 sound (best)' : 'Stable Audio 3 sound', vramGB: VRAM_GB, files: soundModelFiles(expand, best) },
    })
    .then(({ mp3, expanded, mp4 }) => {
      // The sound may have been deleted while it was being made: then there is nothing to keep.
      if (!db.prepare('SELECT 1 FROM AriaSound WHERE id = ?').get(id)) return;
      fs.writeFileSync(soundPath(id), mp3);
      if (mp4) fs.writeFileSync(videoPath(id), mp4);
      db.prepare("UPDATE AriaSound SET status = 'done', error = NULL, took = ?, expanded_prompt = ?, has_video = ? WHERE id = ?").run((Date.now() - started) / 1000, expanded, mp4 ? 1 : null, id);
    })
    .catch((err) => {
      console.error('Aria: a sound failed', err);
      db.prepare("UPDATE AriaSound SET status = 'failed', error = ? WHERE id = ?").run(friendly(err), id);
    });

  return withUrl({ id, prompt: shown, kind: kind.id, seconds: Math.round(seconds), sourceId, seed, status: 'working', error: null, took: null, expandedPrompt: null, lyrics, bpm, keyscale, createdAt, withVoice: Boolean(voice), singer, songModel: songModel && !isSong, quality: best ? 'best' : null, title: null, trimOf: null });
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

/** The .mp3 (or, for sound made for a video, the .mp4 with the sound on it), only if it belongs to this profile and is finished. */
export function readSound(userId: string, id: string, video = false): Buffer | null {
  if (!getSound(userId, id)) return null;
  const file = video ? videoPath(id) : soundPath(id);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

export function deleteSound(userId: string, id: string): 'deleted' | 'working' | 'missing' {
  const sound = getSound(userId, id);
  if (!sound) return 'missing';
  if (sound.status === 'working') return 'working';
  db.prepare('DELETE FROM AriaSound WHERE id = ? AND user_id = ?').run(id, userId);
  // Its soundboard buttons go with it (soundboard.ts). The table is only there once the board has been opened.
  try {
    db.prepare('DELETE FROM AriaBoardButton WHERE sound_id = ? AND user_id = ?').run(id, userId);
  } catch {
    // no soundboard yet
  }
  fs.rmSync(soundPath(id), { force: true });
  fs.rmSync(videoPath(id), { force: true });
  return 'deleted';
}

/** What a sound goes by: the name it was given, or else its description. */
export const soundTitle = (sound: Pick<AriaSound, 'title' | 'prompt'>): string => sound.title || sound.prompt;

/** Give a sound a name. An empty name takes the name away again, so it goes by its description. False when there is no such sound. */
export function renameSound(userId: string, id: string, title: string): boolean {
  ready();
  const name = title.replace(/\s+/g, ' ').trim().slice(0, 120) || null;
  return db.prepare('UPDATE AriaSound SET title = ? WHERE id = ? AND user_id = ?').run(name, id, userId).changes > 0;
}

/** The shortest sound a trim may leave, in seconds. */
export const SHORTEST_TRIM = 0.2;

/**
 * Decide which stretch of a sound to keep, from what was asked for. `start` and `end` are seconds
 * from the beginning, as the person or a Flicker gave them (either may be missing: NaN); `length`
 * is how long the sound is. Gives back the stretch to keep, or throws an Error whose message says,
 * in plain words, why the request makes no sense.
 */
export function trimRange(start: number, end: number, length: number): { start: number; end: number } {
  // Forgiving where the meaning is plain: a missing start is the beginning, a missing end is the
  // very end, and a time before the beginning or past the end is pulled back to it.
  const from = Math.max(0, Number.isFinite(start) ? start : 0);
  const to = Math.min(length, Number.isFinite(end) ? end : length);
  // Strict where a guess could quietly give the wrong clip.
  const long = length.toFixed(1);
  if (from >= length) throw new Error(`The sound is only ${long} seconds long, so nothing starts at ${from} seconds.`);
  if (to <= from) throw new Error(`The end (${to} s) has to come after the start (${from} s). Give both in seconds from the beginning.`);
  if (to - from < SHORTEST_TRIM) throw new Error(`That would leave less than ${SHORTEST_TRIM} seconds of sound. Pick a longer stretch.`);
  if (from === 0 && to === length) throw new Error(`That is already the whole sound (${long} seconds). Give a start, an end, or both.`);
  return { start: from, end: to };
}

/**
 * Keep only a stretch of a finished sound, as a NEW sound (the original stays, like an edited
 * picture in Prism). Nothing is made again: the .mp3's own pieces are copied (mp3-cut.ts), so it
 * is done at once and needs no graphics card. The video that came with a "sound for a video" is
 * not trimmed; the copy is the sound alone.
 */
export function trimSound(userId: string, id: string, from: unknown, to: unknown): AriaSound {
  const sound = getSound(userId, id);
  if (!sound) throw new Error('That sound wasn’t found.');
  if (sound.status !== 'done') throw new Error('That sound isn’t finished yet.');
  const mp3 = readSound(userId, id);
  const length = mp3 && mp3Seconds(mp3);
  if (!mp3 || !length) throw new Error('That sound’s file is missing.');
  const asNumber = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN);
  const range = trimRange(asNumber(from), asNumber(to), length);
  const started = Date.now();
  const cut = cutMp3(mp3, range.start, range.end);
  const newId = crypto.randomUUID();
  const seconds = Math.max(1, Math.round(cut.seconds));
  fs.writeFileSync(soundPath(newId), cut.data);
  try {
    // A copy of the original's row (so its recipe still says how the sound was made), with the new length.
    db.prepare(
      `INSERT INTO AriaSound (id, user_id, prompt, kind, seconds, seed, status, took, createdAt, expanded_prompt, lyrics, bpm, keyscale, with_voice, singer, song_model, quality, title, trim_of)
       SELECT ?, user_id, prompt, kind, ?, seed, 'done', ?, ?, expanded_prompt, lyrics, bpm, keyscale, with_voice, singer, song_model, quality, title, ?
       FROM AriaSound WHERE id = ? AND user_id = ?`,
    ).run(newId, seconds, (Date.now() - started) / 1000, new Date().toISOString(), id, id, userId);
  } catch (err) {
    fs.rmSync(soundPath(newId), { force: true }); // no file without a record of it
    throw err;
  }
  return getSound(userId, newId)!;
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
