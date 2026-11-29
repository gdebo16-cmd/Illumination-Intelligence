// core/creators/library.ts - read-only look at what the user has made, for a Flicker to pick from.

import { listImages } from '@/features/prism/server/images';
import { listFonts } from '@/features/astra/server/fonts';
import { PRISM_STYLES } from '@/features/prism/config/styles';
import { PRISM_MODELS } from '@/features/prism/config/models';
import { customStyles } from '@/features/prism/server/lora/registry';
import { listFigures } from '@/features/eclipse/server/figures';
import { params, str, type Capability } from './contract';

export const listCreations: Capability = {
  app: 'suite',
  toolName: 'list_creations',
  jobKind: 'image',
  description:
    'Look up what the user has in the suite: kind "images" (Prism picture ids, for edit_image or make_figure), "figures" (Eclipse figure ids — this only lists them; use get_figure to check status, make_figure to create one, and blender_run to clean up or export), "fonts" (Astra fonts), "styles" (art style ids, including their trained LoRA styles), or "models" (the Prism painters and what each is good at).',
  parameters: params({ kind: { type: 'string', enum: ['images', 'figures', 'fonts', 'styles', 'models'] } }, ['kind']),
  label: (a) => `Looking up ${str(a.kind) || 'creations'}`,
  run: async (a, ctx) => {
    const kind = str(a.kind);
    let lines: string[];
    if (kind === 'images') {
      lines = listImages(ctx.userId, 12).map((i) => `${i.id} | ${i.mode} | ${i.model} | ${i.prompt.slice(0, 90).replace(/\s+/g, ' ')}`);
    } else if (kind === 'fonts') {
      lines = listFonts(ctx.userId).map((f) => `${f.id} | ${f.name} | ${Object.keys(f.glyphs).length} characters`);
    } else if (kind === 'styles') {
      lines = [...PRISM_STYLES, ...customStyles()].map((s) => `${s.id} | ${s.name}`);
    } else if (kind === 'figures') {
      lines = listFigures(ctx.userId, 20).map((f) => `${f.id} | ${f.status} | ${f.name} | ${f.quality}${f.modelUrl ? ' | .glb ready' : ''}`);
    } else if (kind === 'models') {
      lines = PRISM_MODELS.filter((m) => !('cloud' in m && m.cloud)).map((m) => `${m.id} | ${m.name} | ${m.note}`);
    } else throw new Error('kind must be images, figures, fonts, styles or models.');
    const output = lines.length ? lines.join('\n') : `Nothing yet in "${kind}".`;
    return { output, summary: `${lines.length} ${kind}` };
  },
};
