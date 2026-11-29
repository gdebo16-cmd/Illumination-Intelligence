// features/aria/plugin.ts - what Aria offers the rest of the suite (core/creators/plugin.ts).
// Aria was built to the contract from the start (Project Twilight step B3):
//   - a capability, make_sound, that its own page and a Flicker both use;
//   - its assets: every sound, with the description and settings as its recipe and the .mp3 as its file;
//     sound made for a video is two assets, the sound and the video with the sound on it (an .mp4);
//   - a shelf for list_creations.

import 'server-only';
import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability } from '@/core/creators/contract';
import type { Plugin } from '@/core/creators/plugin';
import { MAX_SECONDS, MUSIC_MAKERS, SINGERS, SOUND_QUALITIES, SONG_MAX_SECONDS, SONG_MOODS, SONG_SPEEDS, SOUND_KINDS, findSinger, fromAssetId, videoAssetId } from './config';
import { deleteSound, getSound, listSounds, readSound, renameSound, soundTitle, startSound, trimSound, waitForSound } from './server/sounds';

const makeSound: Capability = {
  app: 'aria',
  toolName: 'make_sound',
  group: 'creator',
  description:
    'Make a sound with Aria, the local sound generator: a sound effect, an ambience, instrumental music, or a song with singing. ' +
    'Describe what is heard, plainly: the source, the material, the place, the mood. For a song (kind "song"), prompt is the STYLE (genre, instruments, the voice, mood) and lyrics are the words to sing. Only a song can sing; nothing here speaks. To make sound that fits one of the user’s videos, give video_id (kind is then "video"; prompt is optional). It is saved in the user’s Aria and Library. Returns the sound id. This takes a little while.',
  parameters: params(
    {
      prompt: { type: 'string', description: 'What the sound is, e.g. "heavy wooden door creaking open in a stone hall".' },
      video_id: { type: 'string', description: 'A Prism video id (list_creations shows them): Aria watches it and makes sound that fits, saved as a sound and as the video with sound.' },
      kind: { type: 'string', enum: SOUND_KINDS.map((k) => k.id), description: 'effect (one event), ambience (a place), music (instrumental) or song (sung, with lyrics). Default effect.' },
      seconds: { type: 'number', description: `How long, in seconds (up to ${MAX_SECONDS}; a song up to ${SONG_MAX_SECONDS}). Leave out for a sensible length for the kind.` },
      lyrics: { type: 'string', description: 'Only for a song: the words to sing, one sung line per line. Section marks such as [verse] and [chorus] on their own lines help. Leave out for a song without singing.' },
      speed: { type: 'string', enum: SONG_SPEEDS.map((s) => s.id), description: 'Only for a song. Default medium.' },
      mood: { type: 'string', enum: SONG_MOODS.map((m) => m.id), description: 'Only for a song: bright (major key) or dark (minor key). Default bright.' },
      my_voice: { type: 'boolean', description: 'Only for a song, and only when the user asks for their own voice: sing with the sound of the voice they saved in Aria.' },
      singer: { type: 'string', enum: SINGERS.map((s) => s.id), description: `Only for a song: a ready-made singer to sing it. ${SINGERS.map((s) => `${s.id} (${s.note.toLowerCase()})`).join(', ')}. Leave out for the model’s own voice.` },
      quality: { type: 'string', enum: SOUND_QUALITIES.map((q) => q.id), description: 'For an effect, ambience or music made with the sound model: "fast" (default, seconds) or "best" (the full model: cleaner, less metallic, several times slower). Use best when the user asks for higher quality.' },
      maker: { type: 'string', enum: MUSIC_MAKERS.map((m) => m.id), description: 'Only for music: "sound" (default; moods and textures) or "song" (the song model without singing: plays more like a band, with a steady beat; speed and mood then apply).' },
    },
    [],
  ),
  label: (a) => `Making the sound “${str(a.prompt).slice(0, 50)}”`,
  run: async (a, ctx) => {
    // A Flicker already writes a full description, so its words are used as they are (no rewriting).
    const forVideo = typeof a.video_id === 'string' && a.video_id.trim() !== '';
    const started = startSound(ctx.userId, { prompt: a.prompt, kind: forVideo ? 'video' : a.kind === 'video' ? 'effect' : a.kind, video: forVideo ? str(a.video_id).trim() : undefined, seconds: a.seconds, lyrics: a.lyrics, speed: a.speed, mood: a.mood, voice: a.my_voice === true || a.my_voice === 'true' ? 'saved' : findSinger(a.singer) ? 'singer' : undefined, singer: a.singer, maker: a.maker, quality: a.quality, expand: false, priority: ctx.priority });
    madeByFlicker(ctx.userId, started.id, ctx.botId);
    ctx.progress?.({ summary: 'Waiting for the graphics card…' });
    const sound = await waitForSound(ctx.userId, started.id);
    if (sound.status === 'failed') throw new Error(sound.error ?? 'The sound could not be made.');
    // Sound for a video also made the video with the sound on it: a second asset, made by the same Flicker.
    const withVideo = sound.videoUrl ? videoAssetId(sound.id) : null;
    if (withVideo) madeByFlicker(ctx.userId, withVideo, ctx.botId);
    return {
      output: `The sound is finished and saved in the user's Aria and Library (${sound.seconds} seconds). Sound id: ${sound.id}.${withVideo ? ' The video with the sound on it is saved there too.' : ''} Tell the user it is ready there; do not paste a link.`,
      summary: `Made a ${sound.seconds}s sound in ${sound.took?.toFixed(0) ?? '?'}s`,
      assets: withVideo ? [sound.id, withVideo] : [sound.id],
    };
  },
};

const trimSoundTool: Capability = {
  app: 'aria',
  toolName: 'trim_sound',
  group: 'creator',
  description:
    'Keep only a stretch of one of the user’s finished Aria sounds, e.g. to cut silence off the start or end, or to keep just the chorus. It is saved as a NEW sound; the original is kept. Give times in seconds from the beginning. It is done at once (nothing is made again), and the cut lands within about 0.03 seconds of what was asked. Returns the new sound id.',
  parameters: params(
    {
      sound_id: { type: 'string', description: 'The sound to trim (list_creations kind "sounds" shows ids and lengths).' },
      start: { type: 'number', description: 'Where the kept stretch begins, in seconds. Leave out to keep from the beginning.' },
      end: { type: 'number', description: 'Where the kept stretch ends, in seconds. Leave out to keep to the end.' },
    },
    ['sound_id'],
  ),
  label: () => 'Trimming a sound',
  run: async (a, ctx) => {
    const { soundId } = fromAssetId(str(a.sound_id));
    const sound = trimSound(ctx.userId, soundId, a.start, a.end);
    madeByFlicker(ctx.userId, sound.id, ctx.botId);
    return {
      output: `Trimmed. The new sound is ${sound.seconds} seconds long and is saved in the user's Aria and Library beside the original. Sound id: ${sound.id}.`,
      summary: `Trimmed to ${sound.seconds}s`,
      assets: [sound.id],
    };
  },
};

export const ARIA_PLUGIN: Plugin = {
  app: 'aria',
  name: 'Aria',
  makes: ['sound', 'video'],
  capabilities: [makeSound, trimSoundTool],
  assets: (userId) => {
    const sounds = listSounds(userId, 100_000);
    // A finished sound for a video comes with the video with that sound on it: an asset of its own.
    const withVideo = sounds.filter((s) => s.videoUrl);
    return {
      assets: [
        ...sounds.map((s) => ({ id: s.id, type: 'sound' as const, title: soundTitle(s), status: s.status, createdAt: s.createdAt })),
        ...withVideo.map((s) => ({ id: videoAssetId(s.id), type: 'video' as const, title: soundTitle(s), status: s.status, createdAt: s.createdAt })),
      ],
      // Both hang off the video they were made for. A trimmed copy hangs off the sound it was cut from.
      links: [
        ...sounds.filter((s) => s.trimOf).map((s) => ({ parentId: s.trimOf!, childId: s.id, relation: 'trim' })),
        ...sounds.filter((s) => s.sourceId).map((s) => ({ parentId: s.sourceId!, childId: s.id, relation: 'sound' })),
        ...withVideo.filter((s) => s.sourceId).map((s) => ({ parentId: s.sourceId!, childId: videoAssetId(s.id), relation: 'sound' })),
      ],
    };
  },
  recipe: (userId, assetId) => {
    const { soundId: id } = fromAssetId(assetId);
    const sound = getSound(userId, id);
    if (!sound) return null;
    const { prompt, expandedPrompt, kind, seconds, seed, lyrics, bpm, keyscale } = sound;
    if (kind === 'video') return { kind: 'sound', prompt, soundKind: kind, seconds, seed, videoId: sound.sourceId, model: 'mmaudio_large_44k_v2' };
    if (kind === 'song' || sound.songModel) return { kind: 'sound', prompt, lyrics, bpm, keyscale, soundKind: kind, seconds, seed, model: 'ace_step_1.5_turbo', recordedVoice: sound.withVoice && !sound.singer, singer: findSinger(sound.singer)?.name ?? null };
    return { kind: 'sound', prompt, expandedPrompt, soundKind: kind, seconds, seed, model: sound.quality === 'best' ? 'stable_audio_3_medium_base' : 'stable_audio_3_medium' };
  },
  files: (userId, assetId) => {
    const { soundId: id, video } = fromAssetId(assetId);
    const sound = getSound(userId, id);
    if (!sound) return null;
    const name = sound.prompt.replace(/[^\w .-]+/g, '_').slice(0, 50) || id;
    if (video) {
      return {
        previewUrl: null, // features/aria/plugin-view.tsx plays it
        original: () => {
          const data = readSound(userId, id, true);
          return data ? { data, contentType: 'video/mp4', fileName: `${name}.mp4` } : null;
        },
      };
    }
    return {
      previewUrl: null, // a sound is heard, not seen (features/aria/plugin-view.tsx plays it)
      original: () => {
        const data = readSound(userId, id);
        return data ? { data, contentType: 'audio/mpeg', fileName: `${name}.mp3` } : null;
      },
    };
  },
  // A sound made for a video and the video with that sound on it are one row here, with one name,
  // and they are deleted together: the note tells the person so before they approve.
  rename: (userId, assetId, title) => renameSound(userId, fromAssetId(assetId).soundId, title),
  remove: (userId, assetId) => deleteSound(userId, fromAssetId(assetId).soundId),
  removalNote: (userId, assetId) => {
    const { soundId, video } = fromAssetId(assetId);
    if (!getSound(userId, soundId)?.videoUrl) return null;
    return video ? 'The sound that is on this video is deleted too. The video it was made for is kept.' : 'The copy of the video with this sound on it is deleted too. The video it was made for is kept.';
  },
  shelves: [
    {
      kind: 'sounds',
      help: 'Aria sound ids and what each is',
      list: (ctx) => listSounds(ctx.userId, 20).map((s) => `${s.id} | ${s.status} | ${s.kind} | ${s.seconds}s | ${s.title ? `“${s.title}”: ` : ''}${s.prompt.slice(0, 90)}`),
    },
  ],
};
