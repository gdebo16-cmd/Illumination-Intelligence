// features/aether/plugin.ts - what Aether offers the rest of the suite (core/creators/plugin.ts).
// Step 1: its drawings as assets of type "vector". Each drawing's file is its SVG code, written
// from the drawing (toSvg). No Flicker tools yet: they are step 4.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { toSvg } from './config';
import { deleteDrawing, getDrawing, listDrawings, renameDrawing } from './server/drawings';

export const AETHER_PLUGIN: Plugin = {
  app: 'aether',
  name: 'Aether',
  makes: ['vector'],
  assets: (userId) => ({
    assets: listDrawings(userId, 100_000).map((d) => ({ id: d.id, type: 'vector' as const, title: d.name, status: 'done' as const, createdAt: d.createdAt })),
    links: [],
  }),
  // A drawing was not made FROM settings the way a picture is made from a prompt: it is its own
  // recipe. So this says how much is in it.
  recipe: (userId, id) => {
    const drawing = getDrawing(userId, id);
    return drawing ? { kind: 'drawing', shapes: drawing.data.shapes.length, changed: drawing.updatedAt } : null;
  },
  files: (userId, id) => {
    const drawing = getDrawing(userId, id);
    if (!drawing) return null;
    return {
      previewUrl: `/api/aether/drawings/${id}/svg`,
      original: () => ({
        data: Buffer.from(toSvg(drawing.data), 'utf8'),
        contentType: 'image/svg+xml',
        fileName: `${drawing.name.replace(/[^\w .-]+/g, '_') || id}.svg`,
      }),
    };
  },
  rename: renameDrawing,
  remove: (userId, id) => (deleteDrawing(userId, id) ? 'deleted' : 'missing'),
};
