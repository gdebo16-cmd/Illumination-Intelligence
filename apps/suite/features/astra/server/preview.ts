// features/astra/server/preview.ts - a picture of some text set in an Astra font.
//
// The picture is an SVG (a drawing written as text), built straight from the font's characters: pen
// strokes become thick round-ended lines, traced shapes become filled outlines. Each character takes
// as much room as its own ink plus a little on each side, the way the page's own preview spaces them.
// Shown in a Flicker's chat (the preview_font tool) from GET /api/astra/fonts/<id>/preview.

import { BASELINE, GLYPH_SIZE, SIDE_SPACE, SPACE_WIDTH, fallbackFor, isEmptyGlyph, type Glyph } from '@/features/astra/config/astra';
import type { Font } from './fonts';

export const PREVIEW_TEXT_LIMIT = 120;
export const DEFAULT_PREVIEW_TEXT = 'The quick brown fox\njumps over the lazy dog';
const LINE_HEIGHT = GLYPH_SIZE * 1.05;
const MARGIN = 120;

const escapeXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const points = (list: [number, number][], dx: number, dy: number) => list.map(([x, y]) => `${Math.round(x + dx)},${Math.round(y + dy)}`).join(' ');

/** How far a character's ink reaches, left to right. */
function inkWidth(glyph: Glyph): { left: number; right: number } {
  const xs = [...glyph.strokes, ...glyph.shapes].flat().map(([x]) => x);
  return xs.length ? { left: Math.min(...xs), right: Math.max(...xs) } : { left: 0, right: 0 };
}

/** The text as an SVG picture, and which of its characters the font doesn't have yet. */
export function fontPreviewSvg(font: Font, text: string): { svg: string; missing: string[] } {
  const lines = text.replace(/\r/g, '').slice(0, PREVIEW_TEXT_LIMIT).split('\n').slice(0, 4);
  const missing = new Set<string>();
  const drawn: string[] = [];
  let widest = 0;
  lines.forEach((line, row) => {
    let x = 0;
    const dy = row * LINE_HEIGHT;
    for (const char of line) {
      if (char === ' ') {
        x += SPACE_WIDTH;
        continue;
      }
      // A lowercase letter that isn't made yet borrows its capital, as it does in the font file.
      const stand = fallbackFor(char);
      const glyph = font.glyphs[char] ?? (stand ? font.glyphs[stand] : undefined);
      if (!glyph || isEmptyGlyph(glyph)) {
        missing.add(char);
        // An empty box where the character would be.
        drawn.push(`<rect x="${x + SIDE_SPACE}" y="${dy + 300}" width="300" height="${BASELINE - 300}" fill="none" stroke="#5b6270" stroke-width="12" stroke-dasharray="30 24"/>`);
        x += 300 + SIDE_SPACE * 2;
        continue;
      }
      const { left, right } = inkWidth(glyph);
      const dx = x + SIDE_SPACE - left;
      if (glyph.shapes.length) drawn.push(`<path fill-rule="evenodd" d="${glyph.shapes.map((shape) => `M${points(shape, dx, dy).replace(/ /g, ' L')}Z`).join(' ')}"/>`);
      for (const stroke of glyph.strokes) {
        // A single tap of the pen is a dot.
        if (stroke.length === 1) drawn.push(`<circle cx="${Math.round(stroke[0][0] + dx)}" cy="${Math.round(stroke[0][1] + dy)}" r="${font.penWidth / 2}"/>`);
        else drawn.push(`<polyline fill="none" stroke="#f3f5f7" points="${points(stroke, dx, dy)}"/>`);
      }
      x += right - left + SIDE_SPACE * 2;
    }
    widest = Math.max(widest, x);
  });
  const width = Math.max(widest, 600) + MARGIN * 2;
  const height = lines.length * LINE_HEIGHT + MARGIN * 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-MARGIN} ${-MARGIN} ${width} ${height}" width="${Math.round(width / 4)}" height="${Math.round(height / 4)}">` +
    `<title>${escapeXml(font.name)}</title>` +
    `<rect x="${-MARGIN}" y="${-MARGIN}" width="${width}" height="${height}" fill="#14171c"/>` +
    `<g fill="#f3f5f7" stroke-width="${font.penWidth}" stroke-linecap="round" stroke-linejoin="round">${drawn.join('')}</g>` +
    `</svg>`;
  return { svg, missing: [...missing] };
}
