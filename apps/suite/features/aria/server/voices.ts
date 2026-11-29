// features/aria/server/voices.ts - a profile's saved voice, for the singing in a song.
//
// A voice is a short recording (a sentence or two, spoken or sung). When a song is made with it, the
// song model (ACE-Step 1.5) listens to the recording and sings with the sound of that voice: a
// likeness, not an exact copy. The recipe's side of this is in sounds.ts (boxes 11 to 13).
//
// Each profile keeps at most one saved voice: one .wav file in apps/suite/data/aria/voices/, named
// after the profile. It never leaves this PC (and the other PC's ComfyUI, when that one makes the song).
// The page turns whatever the browser recorded into a plain .wav before sending it, so the server and
// ComfyUI only ever see one kind of file.

import 'server-only';
import fs from 'node:fs';
import path from 'node:path';

const VOICE_DIR = path.join(process.cwd(), 'data', 'aria', 'voices');
const voicePath = (userId: string) => path.join(VOICE_DIR, `${userId.replace(/[^\w-]/g, '_')}.wav`);
/** A 30 second recording is under 3 MB; this leaves room and still refuses anything silly. */
const MAX_BYTES = 12 * 1024 * 1024;

/** Check a recording is a .wav of a sensible size. Throws, in plain words, when it isn't. */
export function checkVoice(data: Buffer): Buffer {
  const isWav = data.length > 44 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WAVE';
  if (!isWav) throw new Error('That recording couldn’t be read. Please record it again.');
  if (data.length > MAX_BYTES) throw new Error('That recording is too long. Keep it under 30 seconds.');
  return data;
}

export function saveVoice(userId: string, data: Buffer): void {
  fs.mkdirSync(VOICE_DIR, { recursive: true });
  fs.writeFileSync(voicePath(userId), checkVoice(data));
}

export function readVoice(userId: string): Buffer | null {
  const file = voicePath(userId);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** Whether this profile has a saved voice, and when it was recorded. */
export function voiceInfo(userId: string): { saved: boolean; savedAt: string | null } {
  const file = voicePath(userId);
  return fs.existsSync(file) ? { saved: true, savedAt: fs.statSync(file).mtime.toISOString() } : { saved: false, savedAt: null };
}

export function deleteVoice(userId: string): void {
  fs.rmSync(voicePath(userId), { force: true });
}
