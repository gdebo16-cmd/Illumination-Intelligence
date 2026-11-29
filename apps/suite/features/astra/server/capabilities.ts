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
import { CHARACTERS, GLYPH_SIZE, isEmptyGlyph } from '@/features/astra/config/astra';
import { buildFontFile } from './font-file';
import { cleanGlyph, cleanName, createFont, getFont, saveGlyph } from './fonts';
import { DEFAULT_PREVIEW_TEXT, PREVIEW_TEXT_LIMIT, fontPreviewSvg } from './preview';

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

// ------------------------------------------------------------------ looking at a font
// Added 2026-11-29: a Flicker could draw a font but not see what was in one, show it, or hand over the file.

const findFont = (userId: string, id: unknown) => {
  const font = getFont(userId, str(id));
  if (!font) throw new Error('That font wasn’t found. Use list_creations (kind "fonts") to get a font id.');
  return font;
};

export const astraReadFont: Capability = {
  app: 'astra',
  toolName: 'read_font',
  group: 'creator',
  description:
    'Look inside an Astra font: its name, pen thickness, and which characters it has. Give a character as well to get that character’s pen strokes (the same [x, y] points draw_character takes), for example before redrawing or matching it.',
  parameters: params(
    {
      font_id: { type: 'string', description: 'The font id (list_creations kind "fonts" shows them).' },
      character: { type: 'string', description: 'Optional: one character whose strokes to read, e.g. "A".' },
    },
    ['font_id'],
  ),
  label: (a) => (str(a.character) ? `Reading “${str(a.character).slice(0, 2)}”` : 'Reading the font'),
  run: async (a, ctx) => {
    const font = findFont(ctx.userId, a.font_id);
    const have = Object.keys(font.glyphs).filter((c) => !isEmptyGlyph(font.glyphs[c]));
    const character = [...str(a.character)][0];
    if (character) {
      const glyph = font.glyphs[character];
      if (!glyph || isEmptyGlyph(glyph)) return { output: `The font "${font.name}" has no "${character}" yet. It has: ${have.join(' ') || 'nothing so far'}.`, summary: `No “${character}” yet` };
      // Whole numbers, and long strokes thinned to 40 points: enough to see the shape without filling the reply.
      const thin = (stroke: [number, number][]) => {
        const step = Math.max(1, Math.ceil(stroke.length / 40));
        return stroke.filter((_, i) => i % step === 0 || i === stroke.length - 1).map(([x, y]) => [Math.round(x), Math.round(y)]);
      };
      const traced = glyph.shapes.length ? ` It also has ${glyph.shapes.length} filled outline${glyph.shapes.length === 1 ? '' : 's'} traced from a picture (not listed: they are long).` : '';
      return {
        output: `"${character}" in "${font.name}" (grid ${GLYPH_SIZE} x ${GLYPH_SIZE}, y goes down; pen ${font.penWidth} thick): ${glyph.strokes.length} stroke${glyph.strokes.length === 1 ? '' : 's'}.${traced}\nStrokes: ${JSON.stringify(glyph.strokes.map(thin))}`,
        summary: `“${character}”: ${glyph.strokes.length} strokes`,
      };
    }
    const missing = CHARACTERS.filter((c) => !have.includes(c));
    return {
      output: `Font "${font.name}" (id ${font.id}). Pen thickness ${font.penWidth}. It has ${have.length} of ${CHARACTERS.length} characters: ${have.join(' ') || 'none yet'}.${missing.length && have.length ? ` Not made yet: ${missing.join(' ')}.` : ''} Give "character" to read one character's strokes.`,
      summary: `${font.name}: ${have.length} characters`,
    };
  },
};

export const astraPreviewFont: Capability = {
  app: 'astra',
  toolName: 'preview_font',
  group: 'creator',
  description:
    'Show the user a picture of some text set in one of their Astra fonts. The picture appears in the chat by itself; do not paste a link. Characters the font does not have yet show as empty dashed boxes (a missing small letter borrows its capital).',
  parameters: params(
    {
      font_id: { type: 'string', description: 'The font id (list_creations kind "fonts" shows them).' },
      text: { type: 'string', description: `The text to show, up to ${PREVIEW_TEXT_LIMIT} characters. Leave out for a sentence that uses every letter.` },
    },
    ['font_id'],
  ),
  label: () => 'Previewing the font',
  run: async (a, ctx) => {
    const font = findFont(ctx.userId, a.font_id);
    const text = (typeof a.text === 'string' && a.text.trim() ? a.text : DEFAULT_PREVIEW_TEXT).slice(0, PREVIEW_TEXT_LIMIT);
    const { missing } = fontPreviewSvg(font, text);
    return {
      output: `A picture of “${text.replace(/\n/g, ' / ')}” in the font "${font.name}" is now showing in the chat.${missing.length ? ` The font has no ${missing.join(' ')} yet, so ${missing.length === 1 ? 'that shows' : 'those show'} as empty boxes.` : ''}`,
      summary: `Preview of ${font.name}`,
      // The time on the end makes the browser fetch it again after the font changes.
      image: { url: `/api/astra/fonts/${font.id}/preview?text=${encodeURIComponent(text)}&at=${Date.now()}`, prompt: `“${text}” in ${font.name}` },
    };
  },
};

export const astraExportFont: Capability = {
  app: 'astra',
  toolName: 'export_font',
  group: 'creator',
  description:
    'Turn an Astra font into a font file (.ttf) the user can install on a computer or phone. A download link appears in the chat by itself; do not paste one. The font needs at least one character.',
  parameters: params({ font_id: { type: 'string', description: 'The font id (list_creations kind "fonts" shows them).' } }, ['font_id']),
  label: () => 'Making the font file',
  run: async (a, ctx) => {
    const font = findFont(ctx.userId, a.font_id);
    const made = buildFontFile(font.name, font.glyphs, font.penWidth);
    if (!made) throw new Error('This font has no characters yet, so there is nothing to put in a file. Draw at least one first.');
    const count = Object.keys(font.glyphs).filter((c) => !isEmptyGlyph(font.glyphs[c])).length;
    return {
      output: `The font file for "${font.name}" is ready (${count} character${count === 1 ? '' : 's'}, ${Math.max(1, Math.round(made.length / 1024))} KB, a .ttf). A download link is showing in the chat; tell the user to press it, then open the file to install the font.`,
      summary: `${font.name}.ttf is ready`,
      links: [{ title: `Download ${font.name}.ttf`, url: `/api/astra/fonts/${font.id}/download` }],
    };
  },
};
