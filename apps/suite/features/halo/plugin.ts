// features/halo/plugin.ts - what Halo offers the rest of the suite (core/creators/plugin.ts):
// its assets, and three things a Flicker can do (server/capabilities.ts). Every animation saved in Halo is reported to the asset index, with the settings it
// was made from as its recipe and the Lottie file as its file.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { animationSettings, deleteAnimation, getAnimation, listAnimations, readAnimation, renameAnimation } from './server/animations';
import { haloEditAnimation, haloMakeAnimation, haloShowAnimation } from './server/capabilities';

export const HALO_PLUGIN: Plugin = {
  app: 'halo',
  name: 'Halo',
  makes: ['animation'],
  // What a Flicker can do here: make an animation from a description, look at a saved one, change one.
  capabilities: [haloMakeAnimation, haloShowAnimation, haloEditAnimation],
  assets: (userId) => ({
    assets: listAnimations(userId, 100_000).map((a) => ({ id: a.id, type: 'animation' as const, title: a.name, status: 'done' as const, createdAt: a.createdAt })),
    links: [],
  }),
  recipe: (userId, id) => {
    const settings = animationSettings(userId, id);
    return settings ? { kind: 'animation', ...settings } : null;
  },
  files: (userId, id) => {
    const animation = getAnimation(userId, id);
    if (!animation) return null;
    return {
      previewUrl: null, // an animation is drawn by playing it (features/halo/plugin-view.tsx), not from a picture
      original: () => {
        const lottie = readAnimation(userId, id);
        return lottie === null ? null : { data: Buffer.from(lottie, 'utf8'), contentType: 'application/json', fileName: `${animation.name.replace(/[^\w .-]+/g, '_') || id}.json` };
      },
    };
  },
  rename: renameAnimation,
  remove: (userId, id) => (deleteAnimation(userId, id) ? 'deleted' : 'missing'),
  shelves: [
    {
      kind: 'animations',
      help: 'Halo animation ids (Lottie files the user saved)',
      list: (ctx) => listAnimations(ctx.userId, 20).map((a) => `${a.id} | ${a.name} | ${Math.max(1, Math.round(a.size / 1024))} KB`),
    },
  ],
};
