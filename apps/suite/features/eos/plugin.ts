// features/eos/plugin.ts - what Eos offers the rest of the suite (core/creators/plugin.ts): its
// assets, tools so a Flicker can read and change a plan and write its build brief
// (server/capabilities.ts), and a shelf for list_creations so a Flicker can find the plans.
// Every plan is reported to the asset index as a "plan". Its file is the plan itself, as JSON.

import 'server-only';
import type { Plugin } from '@/core/creators/plugin';
import { planCounts } from './config';
import { eosChangePlan, eosPlanBrief, eosReadPlan, eosStartPlan } from './server/capabilities';
import { deletePlan, getPlan, listPlans, renamePlan } from './server/plans';

/** How long ago, in plain words: "just now", "5 minutes ago", "3 days ago". */
const ago = (when: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(when).getTime()) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
};

export const EOS_PLUGIN: Plugin = {
  app: 'eos',
  name: 'Eos',
  makes: ['plan'],
  // start_plan, read_plan, change_plan and plan_brief, switched on by the "creator" tool id.
  capabilities: [eosStartPlan, eosReadPlan, eosChangePlan, eosPlanBrief],
  shelves: [
    {
      kind: 'plans',
      help: 'Eos plan ids (plans of an app’s pages), for read_plan, change_plan or plan_brief; the plan changed most recently is first, and two plans can have the same name',
      // Two plans can share a name, and a Flicker in a new message no longer has the id it was
      // given earlier: when each was last changed tells it which one was just being worked on.
      list: (ctx) =>
        listPlans(ctx.userId).map((p, i) => {
          const n = planCounts(getPlan(ctx.userId, p.id)?.data ?? { version: 1, shared: [], pages: [] });
          return `${p.id} | ${p.name} | ${n.pages} page${n.pages === 1 ? '' : 's'}, ${n.parts} part${n.parts === 1 ? '' : 's'} | changed ${ago(p.updatedAt)}${i === 0 ? ' (the most recent)' : ''}`;
        }),
    },
  ],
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
