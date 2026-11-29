// features/eos/server/capabilities.ts - what a Flicker can do in Eos (core/creators/contract.ts).
//
// Step 4 of B6 (docs/twilight/twilight-plan.md): a Flicker and a person change the SAME plan.
//
//   start_plan   begin a new plan (a top bar and sidebar on every page, a main area on Page 1)
//   read_plan    the plan in plain lines, every page, region and part with its id
//   change_plan  a list of small changes, all done or none (features/eos/changes.ts)
//   plan_brief   the "build this" brief: the plan written out for a coder (features/eos/brief.ts)
//
// Every change is stored through savePlan(), which runs cleanPlan(): a Flicker can no more store a
// broken plan than the page can. If the plan is open in Eos while a Flicker changes it, the page
// notices within a few seconds and shows the change (components/Eos.tsx).

import 'server-only';
import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability } from '@/core/creators/contract';
import { buildBrief } from '../brief';
import { applyChanges, CHANGE_KINDS, describePlan, MOST_CHANGES } from '../changes';
import { COLUMNS, INPUT_TYPES, LIMITS, PART_TYPES, planCounts, REGION_KINDS } from '../config';
import { createPlan, getPlan, savePlan } from './plans';

const findPlan = (userId: string, id: unknown) => {
  const plan = getPlan(userId, str(id));
  if (!plan) throw new Error('That plan wasn’t found. Use list_creations (kind "plans") to get a plan id, or start_plan to make one.');
  return plan;
};
const openLink = (id: string, name: string) => ({ title: `Open “${name}” in Eos`, url: `/eos?asset=${id}` });
const PLAN_ID = { type: 'string', description: 'The plan id: from start_plan, or what follows "asset=" in the notes of what you did earlier in this chat, or list_creations kind "plans". For a plan you worked on earlier in this chat, use that same id.' };

export const eosStartPlan: Capability = {
  app: 'eos',
  toolName: 'start_plan',
  group: 'creator',
  description:
    'Start a new plan in Eos, the drawing board where the pages of an app are planned before it is built. A plan is not a picture and not code: it is pages, each with regions (header, sidebar, main) that hold parts (inputs, buttons, menu items, tables...). ' +
    'A new plan starts with a top bar and a sidebar that are on every page, and one page with a main area. Returns the plan with its ids; then fill it with change_plan.',
  parameters: params({ name: { type: 'string', description: 'A name for the plan, e.g. "Recipe box".' } }, ['name']),
  label: (a) => `Starting the plan “${str(a.name).slice(0, 40)}”`,
  run: async (a, ctx) => {
    const plan = createPlan(ctx.userId, a.name);
    madeByFlicker(ctx.userId, plan.id, ctx.botId);
    return {
      output: `The plan is started and is in the user's Eos.\n${describePlan(plan.name, plan.id, plan.data)}\nFill it with change_plan. It already has one page, “${plan.data.pages[0]?.name ?? 'Page 1'}”: for the first page the user wants, rename that one (rename_page) instead of adding a page; add_page is for the others.`,
      summary: `Started the plan “${plan.name}”`,
      links: [openLink(plan.id, plan.name)],
      assets: [plan.id],
    };
  },
};

export const eosReadPlan: Capability = {
  app: 'eos',
  toolName: 'read_plan',
  group: 'creator',
  description:
    'Read one of the user’s Eos plans: every page, the regions on it and the parts in each region, each with its id, where each region sits on the grid, and which page each button or menu item leads to. Read a plan before changing one you did not just make.',
  parameters: params({ plan_id: PLAN_ID }, ['plan_id']),
  label: () => 'Reading the plan',
  readOnly: true,
  run: async (a, ctx) => {
    const plan = findPlan(ctx.userId, a.plan_id);
    const n = planCounts(plan.data);
    return {
      output: describePlan(plan.name, plan.id, plan.data),
      summary: `${plan.name}: ${n.pages} page${n.pages === 1 ? '' : 's'}, ${n.parts} part${n.parts === 1 ? '' : 's'}`,
      links: [openLink(plan.id, plan.name)],
    };
  },
};

export const eosChangePlan: Capability = {
  app: 'eos',
  toolName: 'change_plan',
  group: 'creator',
  description:
    `Change one of the user’s Eos plans with a list of up to ${MOST_CHANGES} small changes, done in order. Either all of them are done or none: if one can’t be done you are told which and why, and nothing is changed. ` +
    'Each change is an object with "do" and what that change needs. A page or region can be given by its id or by its name, so you can add a page and use it later in the same list. ' +
    'add_page {name}: a new page with an empty main area called "Main". rename_page {page, name}. remove_page {page}. ' +
    `add_region {kind: ${REGION_KINDS.map((k) => k.id).join(' | ')}, name?, page? (which page; needed when there are several), every_page? (true: shown on every page), x?, y?, w?, h?}. ` +
    'change_region {region, page?, name?, kind?, every_page?, x?, y?, w?, h?}. remove_region {region, page?}. ' +
    `add_part {region, page?, type: ${PART_TYPES.map((t) => `${t.id} (${t.name.toLowerCase()})`).join(' | ')}, label?, placeholder?, input_type? (for type "text": ${INPUT_TYPES.map((t) => t.id).join(' | ')}), leads_to? (for "button" and "menu": the page it opens), position? (1 = first; left out = last)}. ` +
    'change_part {part, label?, placeholder?, input_type?, leads_to? ("nowhere" to clear)}. move_part {part, region?, page?, position?}. remove_part {part}. ' +
    `Regions sit on a grid ${COLUMNS} columns wide: x is the column of the left edge (0 to ${COLUMNS - 1}), w how many columns wide, y the row of the top edge, h how many rows tall. Regions never overlap: others make room. ` +
    'Every part is something the person uses or sees data in: "text" is a box to TYPE in, not words on the page. There is no heading or plain-text part: a page’s name is its title, so never add a part just to show a title or a welcome line. ' +
    `Several pages each have a region called "Main", so give "page" with it. A page shows at most ${LIMITS.regions} regions and a region holds at most ${LIMITS.parts} parts. Only remove what the user asked to have removed: a removal cannot be undone.`,
  parameters: params(
    {
      plan_id: PLAN_ID,
      changes: {
        type: 'array',
        description: 'The changes, in order. Example: [{"do":"add_page","name":"Settings"},{"do":"add_part","region":"Sidebar","type":"menu","label":"Settings","leads_to":"Settings"},{"do":"add_part","region":"Main","page":"Settings","type":"toggle","label":"Dark mode"}]',
        items: {
          type: 'object',
          properties: {
            do: { type: 'string', enum: [...CHANGE_KINDS] },
            page: { type: 'string', description: 'A page: its id or name.' },
            region: { type: 'string', description: 'A region: its id or name.' },
            part: { type: 'string', description: 'A part: its id (or its label, if only one part has it).' },
            name: { type: 'string' },
            kind: { type: 'string', enum: REGION_KINDS.map((k) => k.id) },
            every_page: { type: 'boolean' },
            type: { type: 'string', enum: PART_TYPES.map((t) => t.id) },
            label: { type: 'string' },
            placeholder: { type: 'string' },
            input_type: { type: 'string', enum: INPUT_TYPES.map((t) => t.id) },
            leads_to: { type: 'string', description: 'A page: its id or name. "nowhere" to clear.' },
            position: { type: 'number' },
            x: { type: 'number' },
            y: { type: 'number' },
            w: { type: 'number' },
            h: { type: 'number' },
          },
          required: ['do'],
        },
      },
    },
    ['plan_id', 'changes'],
  ),
  label: (a) => {
    const n = Array.isArray(a.changes) ? a.changes.length : 0;
    return n === 1 ? 'Changing the plan' : `Making ${n} changes to the plan`;
  },
  run: async (a, ctx) => {
    const plan = findPlan(ctx.userId, a.plan_id);
    // Models sometimes send the list as text (JSON in a string); read that too.
    let changes: unknown = a.changes;
    if (typeof changes === 'string') {
      try {
        changes = JSON.parse(changes);
      } catch {
        throw new Error('"changes" couldn’t be read. Send it as a list of objects, each with "do".');
      }
    }
    const { data, done } = applyChanges(plan.data, changes);
    if (!savePlan(ctx.userId, plan.id, { data })) throw new Error('The plan couldn’t be saved.');
    return {
      output: `Done, and saved:\n${done.map((line) => `- ${line}`).join('\n')}\n\nThe plan now:\n${describePlan(plan.name, plan.id, data)}`,
      summary: done.length === 1 ? done[0] : `Made ${done.length} changes to ${plan.name}`,
      links: [openLink(plan.id, plan.name)],
      assets: [plan.id],
    };
  },
};

export const eosPlanBrief: Capability = {
  app: 'eos',
  toolName: 'plan_brief',
  group: 'creator',
  description:
    'Write the build brief for one of the user’s Eos plans: the whole plan as instructions a coder can build the app from (every page and what it holds, what leads where, what the app takes in, and what the plan leaves undecided). ' +
    'Use it when the user wants a plan built, or wants to hand it to a coder. It is written from the plan by the app itself, so it is exact; do not rewrite it or add features to it. A download link appears in the chat by itself; do not paste one.',
  parameters: params({ plan_id: PLAN_ID }, ['plan_id']),
  label: () => 'Writing the build brief',
  readOnly: true,
  run: async (a, ctx) => {
    const plan = findPlan(ctx.userId, a.plan_id);
    return {
      output: buildBrief(plan.name, plan.data),
      summary: `Build brief for ${plan.name}`,
      links: [{ title: `Download the build brief for “${plan.name}”`, url: `/api/eos/plans/${plan.id}/brief` }, openLink(plan.id, plan.name)],
    };
  },
};
