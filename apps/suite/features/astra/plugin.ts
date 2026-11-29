// features/astra/plugin.ts - what Astra offers the rest of the suite (core/creators/plugin.ts):
// tools so a Flicker can start a font and draw its characters, a shelf for list_creations so it can
// see the person's fonts, and its assets: every font.
// A font is built up over time, so it stays one asset; it has no "made from" links.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { astraDrawCharacter, astraExportFont, astraPreviewFont, astraReadFont, astraStartFont } from './server/capabilities';
import { cleanName, deleteFont, getFont, listFonts, updateFont } from './server/fonts';

export const ASTRA_PLUGIN: Plugin = {
  app: 'astra',
  name: 'Astra',
  makes: ['font'],
  // start_font and draw_character, switched on by the "creator" tool id.
  capabilities: [astraStartFont, astraDrawCharacter, astraReadFont, astraPreviewFont, astraExportFont],
  recipe: (userId, id) => {
    const font = getFont(userId, id);
    return font ? { kind: 'font', name: font.name, penWidth: font.penWidth, characters: Object.keys(font.glyphs).join('') } : null;
  },
  assets: (userId) => ({
    assets: listFonts(userId).map((f) => ({ id: f.id, type: 'font' as const, title: f.name, status: 'done' as const, createdAt: f.createdAt })),
    links: [],
  }),
  rename: (userId, id, title) => {
    const name = cleanName(title);
    return name ? updateFont(userId, id, { name }) !== null : false;
  },
  remove: (userId, id) => (deleteFont(userId, id) ? 'deleted' : 'missing'),
  shelves: [
    {
      kind: 'fonts',
      help: 'Astra fonts',
      list: (ctx) => listFonts(ctx.userId).map((f) => `${f.id} | ${f.name} | ${Object.keys(f.glyphs).length} characters`),
    },
  ],
};
