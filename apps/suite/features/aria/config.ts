// Aria's settings, readable by both the browser and the server.
//
// Aria makes sound from a description, running in ComfyUI like Prism's pictures. Two models:
//   - Stable Audio 3 (medium) for sound effects, ambience and instrumental music. It does not sing.
//   - ACE-Step 1.5 for songs: a style plus lyrics, sung.
//   - MMAudio for a video: it watches one of your videos and makes sound that fits what happens in it.
// Music can be made with either of the first two (MUSIC_MAKERS): they sound different.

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

/**
 * What to read aloud while recording a voice. Written to hold most of the sounds of English, high and
 * low, soft and hard, so the song model hears the whole voice and not one corner of it. Each takes
 * about 20 seconds at a calm pace.
 */
export const VOICE_SCRIPTS = [
  'The old lighthouse keeper climbed the winding stairs each evening, humming a tune only he knew. Far below, quick waves washed over smooth grey stones. He lit the great lamp, watched its beam sweep the bay, and thought: every ship deserves a way home.',
  'When morning sun pours through the kitchen window, I like to open it wide and breathe. Fresh bread, cool air, a blue jay shouting from the fence. Whatever the day is going to bring, good or bad, I choose to begin it with a song.',
  'Six bright lanterns hung above the village square, and beneath them people danced until the music stopped. A young fiddler, her cheeks warm with joy, played one more measure, just because she could. Oh, how the echo rang through the valley!',
] as const;

/**
 * Ready-made singers: short clips of made-up voices (made with the song model itself, nobody real), in
 * apps/suite/features/aria/server/singers/<id>.mp3. Picking one has the song sung with that voice, the
 * same way a recording of your own voice is used. `sample` is what was asked for when the clip was made
 * (tools/aria/make-singers.mjs makes them again).
 */
export const SINGERS = [
  { id: 'wren', name: 'Wren', note: 'Warm, gentle woman', sample: 'solo female vocal a cappella, warm gentle alto voice, soft folk singer, intimate, close microphone, no instruments' },
  { id: 'ember', name: 'Ember', note: 'Strong, soulful woman', sample: 'solo female vocal a cappella, powerful soulful voice, rich belting, gospel and soul, no instruments' },
  { id: 'lark', name: 'Lark', note: 'Bright, airy young woman', sample: 'solo female vocal a cappella, bright airy soprano, light pop voice, breathy and sweet, no instruments' },
  { id: 'rowan', name: 'Rowan', note: 'Smooth, easy man', sample: 'solo male vocal a cappella, smooth warm tenor, relaxed pop singer, clear and easy, no instruments' },
  { id: 'flint', name: 'Flint', note: 'Rough, gravelly man', sample: 'solo male vocal a cappella, raspy gravelly rock voice, gritty and worn, blues rock singer, no instruments' },
  { id: 'thane', name: 'Thane', note: 'Deep, low man', sample: 'solo male vocal a cappella, very deep bass baritone voice, slow and resonant, low folk ballad singer, no instruments' },
] as const;
export type SingerId = (typeof SINGERS)[number]['id'];
export const findSinger = (id: unknown) => SINGERS.find((s) => s.id === id) ?? null;

/**
 * What instrumental music is made with. The sound model is quick and good at textures; the song model
 * (the one that sings, here told not to) plays more like a band: steadier rhythm, clearer instruments.
 */
export const MUSIC_MAKERS = [
  { id: 'sound', name: 'Sound model', note: 'Stable Audio: good at moods and textures.' },
  { id: 'song', name: 'Song model', note: 'ACE-Step without singing: plays more like a band, with a steady beat.' },
] as const;
export type MusicMakerId = (typeof MUSIC_MAKERS)[number]['id'];
export const findMusicMaker = (id: unknown) => MUSIC_MAKERS.find((m) => m.id === id) ?? MUSIC_MAKERS[0];

/**
 * How carefully the sound model works (sound effects, ambience, and music made with the sound model).
 * Fast is the quick version of the model: 8 passes. Best is the full model
 * (checkpoints/stable_audio_3_medium_base.safetensors): 50 passes, guided harder by the description.
 * It sounds less metallic and takes several times as long.
 */
export const SOUND_QUALITIES = [
  { id: 'fast', name: 'Fast', note: 'A few seconds. Fine for trying ideas.' },
  { id: 'best', name: 'Best', note: 'The full model: cleaner and less metallic, and several times slower.' },
] as const;
export type SoundQualityId = (typeof SOUND_QUALITIES)[number]['id'];
export const findSoundQuality = (id: unknown) => SOUND_QUALITIES.find((q) => q.id === id) ?? SOUND_QUALITIES[0];

/** The lyric writer: how long a theme may be. */
export const THEME_LIMIT = 300;

/** How many of the newest sounds Aria's side panel lists. */
export const RECENT_SOUNDS = 5;

/** The soundboard: how many buttons a board may hold, and the colours a button may have. */
export const BOARD_LIMIT = 60;
export const BOARD_COLORS = ['#cfd6dc', '#ff8a8a', '#ffb86b', '#f2c14e', '#7ddc9a', '#6bc5ff', '#9b8cff', '#f08bd0'] as const;
export const BOARD_LABEL_LIMIT = 40;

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
