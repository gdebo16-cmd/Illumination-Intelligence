// features/astra/server/capabilities.ts - what a Flicker can do in Astra (core/creators/contract.ts).
//
// Before Project Twilight step B2 a Flicker could list fonts but not make one. Now it can start a
// font and draw its characters as pen strokes. A person can open the same font in Astra and carry
// on by hand; both use the same saving code (features/astra/server/fonts.ts).
//
// A character is drawn on a 1000 x 1000 grid: x goes left to right, y goes DOWN from the top.
// A stroke is a list of [x, y] points, one line of the pen from putting it down to lifting it.

import { madeByFlicker } from '@/core/assets/assets';
import { params, str, type Capability } from '@/core/creators/contract';
import { GLYPH_SIZE } from '@/features/astra/config/astra';
import { cleanGlyph, cleanName, createFont, getFont, saveGlyph } from './fonts';

export const astraStartFont: Capability = {
  app: 'astra',
  toolName: 'start_font',
  group: 'creator',
  description:
    'Start a new, empty font in Astra, the font maker. Returns the font id. Then add characters with draw_character, or tell the user it is ready for them to draw in Astra.',
  parameters: params({ name: { type: 'string', description: 'A name for the font, e.g. "Tall and thin".' } }, ['name']),
  label: (a) => `Starting the font “${str(a.name).slice(0, 40)}”`,
  run: async (a, ctx) => {
    const font = createFont(ctx.userId, cleanName(a.name) ?? 'Untitled');
    madeByFlicker(ctx.userId, font.id, ctx.botId);
    return {
      output: `The font "${font.name}" is started and is in the user's Astra. Font id: ${font.id}. It has no characters yet: add them with draw_character.`,
      summary: `Started the font “${font.name}”`,
      assets: [font.id],
    };
  },
};

export const astraDrawCharacter: Capability = {
  app: 'astra',
  toolName: 'draw_character',
  group: 'creator',
  description:
    `Draw one character of an Astra font as pen strokes, replacing that character if it exists. The drawing grid is ${GLYPH_SIZE} wide and ${GLYPH_SIZE} tall; x goes left to right and y goes DOWN from the top. ` +
    'Capital letters sit between about y=150 (top) and y=800 (the line letters stand on); small letters start near y=400; tails go down to about y=950. ' +
    'Each stroke is one line of the pen as a list of [x, y] points; use several points to make a curve. Example for a capital L: [[[300,150],[300,800],[700,800]]].',
  parameters: params(
    {
      font_id: { type: 'string', description: 'The font id (from start_font, or list_creations kind "fonts").' },
      character: { type: 'string', description: 'The one character to draw, e.g. "A" or "?".' },
      strokes: {
        type: 'array',
        description: 'The pen strokes. Each stroke is an array of [x, y] points.',
        items: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
      },
    },
    ['font_id', 'character', 'strokes'],
  ),
  label: (a) => `Drawing “${str(a.character).slice(0, 2)}”`,
  run: async (a, ctx) => {
    const character = [...str(a.character)][0];
    if (!character) throw new Error('Give the one character to draw.');
    const font = getFont(ctx.userId, str(a.font_id));
    if (!font) throw new Error('That font wasn’t found. Use list_creations (kind "fonts") to get a font id, or start_font to make one.');
    const glyph = cleanGlyph({ strokes: a.strokes, shapes: [] });
    if (!glyph || glyph.strokes.length === 0) {
      throw new Error(`The strokes couldn’t be read. Give an array of strokes, each an array of [x, y] points between 0 and ${GLYPH_SIZE}.`);
    }
    const saved = saveGlyph(ctx.userId, font.id, character, glyph);
    if (!saved) throw new Error('The character couldn’t be saved.');
    const count = Object.keys(saved.glyphs).length;
    return {
      output: `"${character}" is drawn in the font "${saved.name}" (${glyph.strokes.length} stroke${glyph.strokes.length === 1 ? '' : 's'}). The font now has ${count} character${count === 1 ? '' : 's'}.`,
      summary: `Drew “${character}” in ${saved.name}`,
      assets: [saved.id],
    };
  },
};
