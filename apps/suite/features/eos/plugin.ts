// features/eos/plugin.ts - what Eos offers the rest of the suite (core/creators/plugin.ts): its assets.
// Every plan is reported to the asset index as a "plan". Its file is the plan itself, as JSON.
// Flicker tools come in step 4 of B6 (docs/twilight/twilight-plan.md); there are none yet.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { planCounts } from './config';
import { deletePlan, getPlan, listPlans, renamePlan } from './server/plans';

export const EOS_PLUGIN: Plugin = {
  app: 'eos',
  name: 'Eos',
  makes: ['plan'],
  assets: (userId) => ({
    assets: listPlans(userId, 100_000).map((p) => ({ id: p.id, type: 'plan' as const, title: p.name, status: 'done' as const, createdAt: p.createdAt })),
    links: [],
  }),
  // A plan was not made FROM settings the way a picture is made from a prompt: it is its own
  // recipe. So this says how much is in it.
  recipe: (userId, id) => {
    const plan = getPlan(userId, id);
    return plan ? { kind: 'plan', ...planCounts(plan.data), changed: plan.updatedAt } : null;
  },
  files: (userId, id) => {
    const plan = getPlan(userId, id);
    if (!plan) return null;
    return {
      previewUrl: null, // drawn from the data (features/eos/plugin-view.tsx), not from a picture
      original: () => ({
        data: Buffer.from(JSON.stringify({ name: plan.name, ...plan.data }, null, 2), 'utf8'),
        contentType: 'application/json',
        fileName: `${plan.name.replace(/[^\w .-]+/g, '_') || id}.json`,
      }),
    };
  },
  rename: renamePlan,
  remove: (userId, id) => (deletePlan(userId, id) ? 'deleted' : 'missing'),
};
