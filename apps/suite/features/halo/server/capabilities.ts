// features/halo/server/capabilities.ts - what a Flicker can do in Halo (core/creators/contract.ts).
//
// Halo makes an animation from SETTINGS, never from animation code: either one of the ready-made
// templates with its settings filled in, or a shape with moves switched on. The page has a "describe
// it" box that asks a local model to pick those settings (describe.ts); these tools use the same
// thing, then build the Lottie file here on the server the way the page builds it in the browser
// (Halo.tsx), and save it (animations.ts). So what a Flicker makes opens in the Library like any other.
//
//   make_animation   a description in, a saved animation out
//   show_animation   what a saved animation is made of, with a link to watch it
//   edit_animation   a saved animation plus a change in words: a NEW animation (the old one is kept)

import 'server-only';
import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability } from '@/core/creators/contract';
import { MOVES, START_SHAPES } from '@/features/halo/config';
import { animationSettings, getAnimation, saveAnimation } from './animations';
import { describeAnimation, MAX_DESCRIPTION, type DescribedAnimation } from './describe';
import { buildLottie } from './lottie';
import { parsePath } from './path';
import { TEMPLATES, defaultValues } from './templates';

/** The Lottie file and the settings to keep with it, from what the model picked. The same steps as Halo.tsx. */
function build(described: DescribedAnimation, name: string): { animation: object; settings: Record<string, unknown> } {
  if (described.kind === 'template') {
    const template = TEMPLATES.find((t) => t.id === described.template);
    if (!template) throw new Error('Halo couldn’t set that up. Try describing it another way.');
    const values = { ...defaultValues(template), ...described.values };
    return { animation: template.build(values, name, {}), settings: { mode: 'template', template: template.id, values, layers: {} } };
  }
  const shape = START_SHAPES.find((s) => s.id === described.shape) ?? START_SHAPES[0];
  const picked = new Map(described.moves.map((m) => [m.id, m.strength]));
  const moves = Object.fromEntries(MOVES.map((m) => [m.id, { on: picked.has(m.id), strength: picked.get(m.id) ?? 0.5 }]));
  const outline = described.outline ? { color: described.outline, width: 6 } : null;
  const { color, seconds, pivot, shade, inner } = described;
  return {
    animation: buildLottie({ name, paths: parsePath(shape.d).paths, color, moves, seconds, pivot, shade, outline, inner }),
    settings: { mode: 'shape', shape: shape.id, color, moves, seconds, pivot, shade, outline, inner },
  };
}

/** A saved animation's settings in a sentence or two, for the model (and for describing a change). */
function inWords(settings: Record<string, unknown>): string {
  if (settings.mode === 'template') {
    const template = TEMPLATES.find((t) => t.id === settings.template);
    const values = (settings.values ?? {}) as Record<string, unknown>;
    const set = (template?.settings ?? []).map((s) => `${s.label}: ${String(values[s.id] ?? s.default)}`).join('; ');
    return `The ready-made "${template?.name ?? String(settings.template)}" (${template?.description ?? 'a template'}). Settings: ${set || 'the defaults'}.`;
  }
  if (settings.mode === 'shape') {
    const moves = Object.entries((settings.moves ?? {}) as Record<string, { on?: boolean; strength?: number }>)
      .filter(([, m]) => m.on)
      .map(([id, m]) => `${MOVES.find((x) => x.id === id)?.name ?? id} (strength ${m.strength ?? 0.5})`);
    const shape = START_SHAPES.find((s) => s.id === settings.shape)?.name ?? (settings.shape === 'upload' ? 'a shape the user uploaded' : String(settings.shape));
    const inner = Array.isArray(settings.inner) ? settings.inner.length : 0;
    return (
      `A ${shape} shape, colour ${String(settings.color)}${settings.shade ? `, shaded into ${String(settings.shade)}` : ''}` +
      `${settings.outline ? `, outlined in ${String((settings.outline as { color?: string }).color)}` : ''}${inner ? `, with ${inner} smaller cop${inner === 1 ? 'y' : 'ies'} inside` : ''}. ` +
      `It loops every ${String(settings.seconds)} seconds, turning about its ${String(settings.pivot)}. Moves: ${moves.join(', ') || 'none (it holds still)'}.`
    );
  }
  return 'Its settings were not kept, so only the finished file is known.';
}

const libraryLink = (id: string, name: string) => [{ title: `Watch “${name}” in the Library`, url: `/library?asset=${encodeURIComponent(id)}` }];

async function makeAndSave(description: string, name: string, userId: string, botId: string) {
  const described = await describeAnimation(description, userId);
  const title = name || described.name || 'Halo animation';
  const { animation, settings } = build(described, title);
  const saved = saveAnimation(userId, title, animation, settings);
  madeByFlicker(userId, saved.id, botId);
  return { saved, settings };
}

export const haloMakeAnimation: Capability = {
  app: 'halo',
  toolName: 'make_animation',
  group: 'creator',
  description:
    'Make a small looping animation (a Lottie file) with Halo, from a description, and save it in the user’s Halo and Library. Halo sets up either a ready-made piece ' +
    `(${TEMPLATES.map((t) => t.name.toLowerCase()).join(', ')}) or one shape (${START_SHAPES.map((s) => s.name.toLowerCase()).join(', ')}) ` +
    `with moves (${MOVES.map((m) => m.name.toLowerCase()).join(', ')}), colours, shading and an outline. It cannot draw new shapes or scenes. ` +
    'Describe the shape or piece, its colours, and how it moves, in one or two sentences. Returns the animation id.',
  parameters: params(
    {
      description: { type: 'string', description: `What it is and how it moves, e.g. "a gold star that pulses and slowly spins". Up to ${MAX_DESCRIPTION} characters.` },
      name: { type: 'string', description: 'Optional: a name for it.' },
    },
    ['description'],
  ),
  label: (a) => `Making the animation “${str(a.description).slice(0, 50)}”`,
  run: async (a, ctx) => {
    const description = str(a.description);
    if (!description) throw new Error('Describe the animation first.');
    const { saved, settings } = await makeAndSave(description.slice(0, MAX_DESCRIPTION), str(a.name), ctx.userId, ctx.botId);
    return {
      output: `The animation "${saved.name}" is made and saved in the user's Halo and Library. Animation id: ${saved.id}. What Halo set up: ${inWords(settings)} A link to watch it is showing in the chat; do not paste one.`,
      summary: `Made “${saved.name}”`,
      links: libraryLink(saved.id, saved.name),
      assets: [saved.id],
    };
  },
};

export const haloShowAnimation: Capability = {
  app: 'halo',
  toolName: 'show_animation',
  group: 'creator',
  description:
    'Look at one of the user’s saved Halo animations: what it is made of (shape or ready-made piece, colours, moves, how long a loop is), and put a link in the chat that opens it playing in the Library. Use it to preview an animation, or before edit_animation.',
  parameters: params({ animation_id: { type: 'string', description: 'The animation id (list_creations kind "animations" shows them).' } }, ['animation_id']),
  label: () => 'Looking at the animation',
  run: async (a, ctx) => {
    const id = str(a.animation_id);
    const animation = getAnimation(ctx.userId, id);
    if (!animation) throw new Error('That animation wasn’t found. Use list_creations (kind "animations") to get an id.');
    return {
      output: `"${animation.name}" (id ${animation.id}, ${Math.max(1, Math.round(animation.size / 1024))} KB, saved ${animation.createdAt.slice(0, 10)}). ${inWords(animationSettings(ctx.userId, id) ?? {})} A link that opens it playing is showing in the chat; do not paste one.`,
      summary: animation.name,
      links: libraryLink(animation.id, animation.name),
    };
  },
};

export const haloEditAnimation: Capability = {
  app: 'halo',
  toolName: 'edit_animation',
  group: 'creator',
  description:
    'Change one of the user’s saved Halo animations, by saying what should be different (a colour, a move, the speed, the shape). It is saved as a NEW animation; the old one is kept. Returns the new animation id.',
  parameters: params(
    {
      animation_id: { type: 'string', description: 'The animation to start from (list_creations kind "animations" shows them).' },
      change: { type: 'string', description: 'What to change, e.g. "make it blue and spin faster".' },
    },
    ['animation_id', 'change'],
  ),
  label: (a) => `Changing the animation: ${str(a.change).slice(0, 40)}`,
  run: async (a, ctx) => {
    const id = str(a.animation_id);
    const change = str(a.change);
    const animation = getAnimation(ctx.userId, id);
    if (!animation) throw new Error('That animation wasn’t found. Use list_creations (kind "animations") to get an id.');
    if (!change) throw new Error('Say what should change.');
    const settings = animationSettings(ctx.userId, id) ?? {};
    if (settings.mode !== 'template' && settings.mode !== 'shape') throw new Error('This animation was saved without its settings, so it can’t be changed here. Make a new one with make_animation.');
    if (settings.shape === 'upload') throw new Error('This animation uses a shape the user uploaded, which only the Halo page can change.');
    // The model that picks settings is told what there is now and what to change, and picks the full set again.
    const { saved, settings: next } = await makeAndSave(`Now: ${inWords(settings)} Change: ${change}. Keep everything else the same.`.slice(0, MAX_DESCRIPTION * 3), animation.name, ctx.userId, ctx.botId);
    return {
      output: `A changed copy of "${animation.name}" is saved (the old one is kept). New animation id: ${saved.id}. It is now: ${inWords(next)} A link to watch it is showing in the chat; do not paste one.`,
      summary: `Changed “${saved.name}”`,
      links: libraryLink(saved.id, saved.name),
      assets: [saved.id],
    };
  },
};
