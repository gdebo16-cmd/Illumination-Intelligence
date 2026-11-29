// core/creators/library.ts - read-only look at what the user has made, for a Flicker to pick from.
//
// Core does not know what there is to look up. Each app puts its own "shelves" in its plugin
// (pictures, styles and painters from Prism, fonts from Astra, figures from Eclipse), and this one
// tool lists whichever shelf the model asks for (core/creators/plugin.ts).

import { params, str, type Capability } from './contract';
import { shelves } from './plugin';

const kinds = () => shelves().map((s) => s.kind);

export const listCreations: Capability = {
  app: 'suite',
  toolName: 'list_creations',
  jobKind: 'image',
  // Read when a Flicker's tools are put together, by which time every app's plugin is registered.
  get description() {
    return `Look up what the user has in the suite: ${shelves().map((s) => `kind "${s.kind}" (${s.help})`).join(', ')}.`;
  },
  get parameters() {
    return params({ kind: { type: 'string', enum: kinds() } }, ['kind']);
  },
  label: (a) => `Looking up ${str(a.kind) || 'creations'}`,
  run: async (a, ctx) => {
    const kind = str(a.kind);
    const shelf = shelves().find((s) => s.kind === kind);
    if (!shelf) throw new Error(`kind must be one of: ${kinds().join(', ')}.`);
    const lines = await shelf.list(ctx);
    const output = lines.length ? lines.join('\n') : `Nothing yet in "${kind}".`;
    return { output, summary: `${lines.length} ${kind}` };
  },
};
