// features/prism/plugin.ts - what Prism offers the rest of the suite (core/creators/plugin.ts).
//
//   - tools for Flickers: make_image (tool id "make_image") and edit_image (tool id "creator");
//   - shelves for list_creations: the person's pictures, the art styles, the painters;
//   - the picture source: how another app (Eclipse) reads one of the person's pictures;
//   - its assets: every picture and video, and what each was made from, for the asset index.

import 'server-only';
import { asTool } from '@/core/creators/contract';
import type { Plugin } from '@/core/creators/plugin';
import { PRISM_MODELS } from './config/models';
import { PRISM_STYLES } from './config/styles';
import { prismEdit, prismGenerate } from './server/capabilities';
import { getImage, listImages, readImageFile } from './server/images';
import { listVideos } from './server/videos';
import { customStyles } from './server/lora/registry';

/** More than anyone has: the index wants all of them, not the newest page. */
const ALL = 100_000;

export const PRISM_PLUGIN: Plugin = {
  app: 'prism',
  makes: ['image', 'video'],
  assets: (userId) => {
    const images = listImages(userId, ALL);
    const videos = listVideos(userId, ALL);
    const videoIds = new Set(videos.map((v) => v.id));
    return {
      assets: [
        ...images.map((i) => ({ id: i.id, type: 'image' as const, title: i.prompt, status: 'done' as const, createdAt: i.createdAt })),
        ...videos.map((v) => ({ id: v.id, type: 'video' as const, title: v.prompt, status: v.status, createdAt: v.createdAt })),
      ],
      links: [
        // A picture made from another picture: an edit, a bigger copy, or a cut-out.
        ...images.filter((i) => i.sourceId).map((i) => ({ parentId: i.sourceId!, childId: i.id, relation: i.mode === 'create' ? 'edit' : i.mode })),
        // A smoothed video comes from a video; any other video that began as a picture comes from that picture.
        ...videos.filter((v) => v.smoothOf).map((v) => ({ parentId: v.smoothOf!, childId: v.id, relation: 'smooth' })),
        // (A smoothed video whose original was deleted falls back to the picture, so its chain is not cut.)
        ...videos.filter((v) => v.imageId && (!v.smoothOf || !videoIds.has(v.smoothOf))).map((v) => ({ parentId: v.imageId!, childId: v.id, relation: 'animate' })),
      ],
    };
  },
  toolGroups: {
    make_image: [asTool(prismGenerate)],
    creator: [asTool(prismEdit)],
  },
  shelves: [
    {
      kind: 'images',
      help: 'Prism picture ids, for edit_image or make_figure',
      list: (ctx) => listImages(ctx.userId, 12).map((i) => `${i.id} | ${i.mode} | ${i.model} | ${i.prompt.slice(0, 90).replace(/\s+/g, ' ')}`),
    },
    {
      kind: 'styles',
      help: 'art style ids, including their trained LoRA styles',
      list: () => [...PRISM_STYLES, ...customStyles()].map((s) => `${s.id} | ${s.name}`),
    },
    {
      kind: 'models',
      help: 'the Prism painters and what each is good at',
      list: () => PRISM_MODELS.filter((m) => !('cloud' in m && m.cloud)).map((m) => `${m.id} | ${m.name} | ${m.note}`),
    },
  ],
  pictures: {
    get: (userId, id) => {
      const image = getImage(userId, id);
      return image ? { id: image.id, prompt: image.prompt } : null;
    },
    readFile: readImageFile,
  },
};
