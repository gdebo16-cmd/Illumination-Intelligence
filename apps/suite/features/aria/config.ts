// Aria's settings, readable by both the browser and the server.
//
// Aria makes sound from a description with Stable Audio 3 (medium), running in ComfyUI like Prism's
// pictures. That model makes sound effects, ambience and instrumental music. It does not sing.

/** What kind of sound it is. Each kind suggests a length, and tells the person what to describe. */
export const SOUND_KINDS = [
  { id: 'effect', name: 'Sound effect', seconds: 5, hint: 'One event: a door creaking open, a sword drawn, a dragon’s roar.' },
  { id: 'ambience', name: 'Ambience', seconds: 30, hint: 'A place: rain on a tin roof, a tavern at night, wind in pines.' },
  { id: 'music', name: 'Music', seconds: 45, hint: 'Style, instruments and mood: slow lute and flute, medieval, calm.' },
] as const;
export type SoundKindId = (typeof SOUND_KINDS)[number]['id'];
export const findSoundKind = (id: unknown) => SOUND_KINDS.find((k) => k.id === id) ?? SOUND_KINDS[0];

/** How long a sound may be, in seconds. Longer takes longer to make. */
export const MIN_SECONDS = 1;
export const MAX_SECONDS = 120;
export const cleanSeconds = (value: unknown, fallback: number) => {
  // A Flicker's model often sends a number as text ("20"), so that counts too.
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, n))) : fallback;
};

export const PROMPT_LIMIT = 600;
