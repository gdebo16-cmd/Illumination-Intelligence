// features/astra/plugin.ts - what Astra offers the rest of the suite (core/creators/plugin.ts):
// a shelf for list_creations, so a Flicker can see the person's fonts, and its assets: every font.
// A font is built up over time, so it stays one asset; it has no "made from" links.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { getFont, listFonts } from './server/fonts';

export const ASTRA_PLUGIN: Plugin = {
  app: 'astra',
  name: 'Astra',
  makes: ['font'],
  recipe: (userId, id) => {
    const font = getFont(userId, id);
    return font ? { kind: 'font', name: font.name, penWidth: font.penWidth, characters: Object.keys(font.glyphs).join('') } : null;
  },
  assets: (userId) => ({
    assets: listFonts(userId).map((f) => ({ id: f.id, type: 'font' as const, title: f.name, status: 'done' as const, createdAt: f.createdAt })),
    links: [],
  }),
  shelves: [
    {
      kind: 'fonts',
      help: 'Astra fonts',
      list: (ctx) => listFonts(ctx.userId).map((f) => `${f.id} | ${f.name} | ${Object.keys(f.glyphs).length} characters`),
    },
  ],
};
