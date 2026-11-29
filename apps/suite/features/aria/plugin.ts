// features/aria/plugin.ts - what Aria offers the rest of the suite (core/creators/plugin.ts).
// Aria was built to the contract from the start (Project Twilight step B3):
//   - a capability, make_sound, that its own page and a Flicker both use;
//   - its assets: every sound, with the description and settings as its recipe and the .mp3 as its file;
//   - a shelf for list_creations.

import 'server-only';
import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability } from '@/core/creators/contract';
import type { Plugin } from '@/core/creators/plugin';
import { MAX_SECONDS, SOUND_KINDS } from './config';
import { getSound, listSounds, readSound, startSound, waitForSound } from './server/sounds';

const makeSound: Capability = {
  app: 'aria',
  toolName: 'make_sound',
  group: 'creator',
  description:
    'Make a sound with Aria, the local sound generator: a sound effect, an ambience, or instrumental music (no singing or speech). ' +
    'Describe what is heard, plainly: the source, the material, the place, the mood. It is saved in the user’s Aria and Library. Returns the sound id. This takes a little while.',
  parameters: params(
    {
      prompt: { type: 'string', description: 'What the sound is, e.g. "heavy wooden door creaking open in a stone hall".' },
      kind: { type: 'string', enum: SOUND_KINDS.map((k) => k.id), description: 'effect (one event), ambience (a place) or music. Default effect.' },
      seconds: { type: 'number', description: `How long, in seconds (up to ${MAX_SECONDS}). Leave out for a sensible length for the kind.` },
    },
    ['prompt'],
  ),
  label: (a) => `Making the sound “${str(a.prompt).slice(0, 50)}”`,
  run: async (a, ctx) => {
    // A Flicker already writes a full description, so its words are used as they are (no rewriting).
    const started = startSound(ctx.userId, { prompt: a.prompt, kind: a.kind, seconds: a.seconds, expand: false, priority: ctx.priority });
    madeByFlicker(ctx.userId, started.id, ctx.botId);
    ctx.progress?.({ summary: 'Waiting for the graphics card…' });
    const sound = await waitForSound(ctx.userId, started.id);
    if (sound.status === 'failed') throw new Error(sound.error ?? 'The sound could not be made.');
    return {
      output: `The sound is finished and saved in the user's Aria and Library (${sound.seconds} seconds). Sound id: ${sound.id}. Tell the user it is ready there; do not paste a link.`,
      summary: `Made a ${sound.seconds}s sound in ${sound.took?.toFixed(0) ?? '?'}s`,
      assets: [sound.id],
    };
  },
};

export const ARIA_PLUGIN: Plugin = {
  app: 'aria',
  name: 'Aria',
  makes: ['sound'],
  capabilities: [makeSound],
  assets: (userId) => ({
    assets: listSounds(userId, 100_000).map((s) => ({ id: s.id, type: 'sound' as const, title: s.prompt, status: s.status, createdAt: s.createdAt })),
    links: [],
  }),
  recipe: (userId, id) => {
    const sound = getSound(userId, id);
    if (!sound) return null;
    const { prompt, expandedPrompt, kind, seconds, seed } = sound;
    return { kind: 'sound', prompt, expandedPrompt, soundKind: kind, seconds, seed, model: 'stable_audio_3_medium' };
  },
  files: (userId, id) => {
    const sound = getSound(userId, id);
    if (!sound) return null;
    return {
      previewUrl: null, // a sound is heard, not seen (features/aria/plugin-view.tsx plays it)
      original: () => {
        const data = readSound(userId, id);
        return data ? { data, contentType: 'audio/mpeg', fileName: `${sound.prompt.replace(/[^\w .-]+/g, '_').slice(0, 50) || id}.mp3` } : null;
      },
    };
  },
  shelves: [
    {
      kind: 'sounds',
      help: 'Aria sound ids and what each is',
      list: (ctx) => listSounds(ctx.userId, 20).map((s) => `${s.id} | ${s.status} | ${s.kind} | ${s.seconds}s | ${s.prompt.slice(0, 90)}`),
    },
  ],
};
