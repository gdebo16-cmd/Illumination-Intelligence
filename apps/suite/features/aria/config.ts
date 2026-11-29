// Aria's settings, readable by both the browser and the server.
//
// Aria makes sound from a description, running in ComfyUI like Prism's pictures. Two models:
//   - Stable Audio 3 (medium) for sound effects, ambience and instrumental music. It does not sing.
//   - ACE-Step 1.5 for songs: a style plus lyrics, sung.
//   - MMAudio for a video: it watches one of your videos and makes sound that fits what happens in it.

/** What kind of sound it is. Each kind suggests a length, and tells the person what to describe. */
export const SOUND_KINDS = [
  { id: 'effect', name: 'Sound effect', seconds: 5, hint: 'One event: a door creaking open, a sword drawn, a dragon’s roar.' },
  { id: 'ambience', name: 'Ambience', seconds: 30, hint: 'A place: rain on a tin roof, a tavern at night, wind in pines.' },
  { id: 'music', name: 'Music', seconds: 45, hint: 'Style, instruments and mood: slow lute and flute, medieval, calm.' },
  { id: 'song', name: 'Song', seconds: 60, hint: 'The style of the song: folk ballad, acoustic guitar, warm female voice, gentle.' },
  { id: 'video', name: 'For a video', seconds: 8, hint: 'What should be heard (or leave empty and Aria goes by what it sees): footsteps on gravel, a crackling fire.' },
] as const;
export type SoundKindId = (typeof SOUND_KINDS)[number]['id'];
export const findSoundKind = (id: unknown) => SOUND_KINDS.find((k) => k.id === id) ?? SOUND_KINDS[0];

/** How long a sound may be, in seconds. Longer takes longer to make. A song may be longer. */
export const MIN_SECONDS = 1;
export const MAX_SECONDS = 120;
export const SONG_MAX_SECONDS = 240;
/** The longest video Aria makes sound for. The model works best on short clips. */
export const VIDEO_MAX_SECONDS = 30;
export const maxSecondsFor = (kind: SoundKindId) => (kind === 'song' ? SONG_MAX_SECONDS : MAX_SECONDS);
export const cleanSeconds = (value: unknown, fallback: number, max: number = MAX_SECONDS) => {
  // A Flicker's model often sends a number as text ("20"), so that counts too.
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.min(max, Math.max(MIN_SECONDS, n))) : Math.min(fallback, max);
};

/**
 * Sound made for a video gives two things: the sound, and the video with the sound on it. Each is an
 * asset of its own in the Library. The sound keeps the plain id; the video's id is the same with this
 * on the end.
 */
const VIDEO_ENDING = '-video';
export const videoAssetId = (soundId: string) => `${soundId}${VIDEO_ENDING}`;
/** Which sound an asset id belongs to, and whether the id means its video with sound. */
export const fromAssetId = (id: string) =>
  id.endsWith(VIDEO_ENDING) ? { soundId: id.slice(0, -VIDEO_ENDING.length), video: true } : { soundId: id, video: false };

/** A voice recording for a song's singing: how short is too short to go by, and where recording stops by itself. */
export const VOICE_MIN_SECONDS = 3;
export const VOICE_MAX_SECONDS = 30;

export const PROMPT_LIMIT = 600;
export const LYRICS_LIMIT = 3000;

/** A song's speed, in beats a minute. */
export const SONG_SPEEDS = [
  { id: 'slow', name: 'Slow', bpm: 75 },
  { id: 'medium', name: 'Medium', bpm: 110 },
  { id: 'fast', name: 'Fast', bpm: 140 },
] as const;
export type SongSpeedId = (typeof SONG_SPEEDS)[number]['id'];
export const findSongSpeed = (id: unknown) => SONG_SPEEDS.find((s) => s.id === id) ?? SONG_SPEEDS[1];

/** A song's mood: bright songs are written in a major key, dark ones in a minor key. */
export const SONG_MOODS = [
  { id: 'bright', name: 'Bright (happy)' },
  { id: 'dark', name: 'Dark (sad)' },
] as const;
export type SongMoodId = (typeof SONG_MOODS)[number]['id'];
export const findSongMood = (id: unknown) => SONG_MOODS.find((m) => m.id === id) ?? SONG_MOODS[0];
