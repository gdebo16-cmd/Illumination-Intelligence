// features/eclipse/plugin.ts - what Eclipse offers the rest of the suite (core/creators/plugin.ts):
// the 3D and Blender tools for Flickers (tool id "eclipse"), a shelf of the person's figures, and
// its assets: every figure and what it was made from (a Prism picture, or another figure).

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { deleteFigure, getFigure, listFigures, readFigureFile, renameFigure } from './server/figures';
import { ECLIPSE_CAPABILITIES } from './server/flicker-tools';

export const ECLIPSE_PLUGIN: Plugin = {
  app: 'eclipse',
  name: 'Eclipse',
  makes: ['figure'],
  accepts: ['image', 'figure'],
  recipe: (userId, id) => {
    const figure = getFigure(userId, id);
    if (!figure) return null;
    const { name, mode, quality, removeBackground, seed, sourceImageId, sourceFigureId, edits } = figure;
    return { kind: 'figure', name, mode, quality, removeBackground, seed, sourceImageId, sourceFigureId, edits };
  },
  files: (userId, id) => {
    const figure = getFigure(userId, id);
    if (!figure) return null;
    return {
      // The picture it was made from stands in as its small preview.
      previewUrl: figure.sourceUrl,
      original: () => {
        const data = readFigureFile(userId, id, 'model');
        return data ? { data, contentType: 'model/gltf-binary', fileName: `${figure.name.replace(/[^\w .-]+/g, '_').slice(0, 60) || id}.glb` } : null;
      },
    };
  },
  assets: (userId) => {
    const figures = listFigures(userId, 100_000);
    const figureIds = new Set(figures.map((f) => f.id));
    return {
      assets: figures.map((f) => ({ id: f.id, type: 'figure' as const, title: f.name, status: f.status, createdAt: f.createdAt })),
      links: [
        // An edited copy comes from a figure; a figure made from a Prism picture comes from that picture.
        ...figures.filter((f) => f.sourceFigureId).map((f) => ({ parentId: f.sourceFigureId!, childId: f.id, relation: 'edit' })),
        // (An edited copy whose original was deleted falls back to the picture, so its chain is not cut.)
        ...figures
          .filter((f) => f.sourceImageId && (f.mode === 'make' || !f.sourceFigureId || !figureIds.has(f.sourceFigureId)))
          .map((f) => ({ parentId: f.sourceImageId!, childId: f.id, relation: 'to_3d' })),
      ],
    };
  },
  rename: renameFigure,
  remove: deleteFigure,
  // make_figure, get_figure, look_at_figure, edit_figure and blender_run, switched on by the "eclipse" tool id.
  capabilities: ECLIPSE_CAPABILITIES,
  shelves: [
    {
      kind: 'figures',
      help: 'Eclipse figure ids — this only lists them; use get_figure to check status, make_figure to create one, and blender_run to clean up or export',
      list: (ctx) => listFigures(ctx.userId, 20).map((f) => `${f.id} | ${f.status} | ${f.name} | ${f.quality}${f.modelUrl ? ' | .glb ready' : ''}`),
    },
  ],
};
