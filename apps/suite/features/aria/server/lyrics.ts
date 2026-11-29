// features/aria/server/lyrics.ts - the lyric writer: a theme goes in, the words of a song come out.
//
// A local language model (through core/models/ollama.ts, waiting its turn in the line for the graphics
// card like every other job) writes the words in the form the song model reads: one sung line per
// line, with [verse] and [chorus] on lines of their own. How much it writes follows the song's length.

import 'server-only';
import { BACKGROUND_MODEL } from '@/core/models/catalog';
import { askOllama, ModelError } from '@/core/models/ollama';
import { gpuQueue, OLLAMA_NUM_CTX } from '@/core/queue/queue';
import { LYRICS_LIMIT, PROMPT_LIMIT, THEME_LIMIT } from '@/features/aria/config';

const SYSTEM = `You write song lyrics. You are given a theme, the style of the music, and how long the song is.
Rules:
- Output ONLY the lyrics. No title, no explanation, no quotation marks, no notes about the music.
- Put each sung line on its own line. Keep lines short: 4 to 9 words.
- Mark the parts with tags on their own lines: [verse], [chorus], [bridge], [outro]. Use only these tags.
- Leave one empty line between parts.
- Sing about the theme with concrete pictures (things seen, heard, touched), not vague feelings.
- Give the chorus a line worth repeating, and repeat the chorus word for word each time it comes back.
- Rhyme lightly where it comes easily; never force a rhyme.
- Fit the style: a sea shanty sounds like a sea shanty, a lullaby like a lullaby.
- Write in English unless the theme is written in another language.`;

/** About how much to write for a song of this length: a sung line takes four or five seconds. */
function shape(seconds: number): string {
  if (seconds <= 25) return 'one [verse] of 4 lines only';
  if (seconds <= 50) return 'one [verse] of 4 lines, then a [chorus] of 4 lines';
  if (seconds <= 100) return '[verse] of 4 lines, [chorus] of 4 lines, a second [verse] of 4 lines, then the [chorus] again';
  if (seconds <= 170) return '[verse], [chorus], [verse], [chorus], a [bridge] of 2 to 4 lines, then the [chorus] a last time; verses and choruses 4 lines each';
  return '[verse], [chorus], [verse], [chorus], [bridge], [verse], [chorus], [outro]; verses and choruses 4 lines each, the bridge and outro 2 to 4';
}

/** Tidy what the model wrote into what the song model reads. */
function clean(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/```[a-z]*\n?|```/gi, '')
    // Models like "**Verse 1:**" or "(Chorus)"; the song model wants "[verse]" on a line of its own.
    .replace(/^[ \t]*[*_#>\s]*[\[(]?\s*(intro|verse|pre-?chorus|chorus|bridge|outro)\s*\d*\s*[\])]?\s*:?[*_\s]*$/gim, (_, part: string) => `[${part.toLowerCase().replace('-', '')}]`)
    .split('\n')
    // Markdown marks go, and so does a full stop or comma at the end of a sung line.
    .map((line) => line.replace(/^[\s*_>-]+|[\s*_]+$/g, '').replace(/[.,;]$/, ''))
    .join('\n')
    // An empty line before each part, so the parts read as parts.
    .replace(/\n+(\[[a-z]+\])/g, '\n\n$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, LYRICS_LIMIT);
}

/** Write lyrics on a theme. Throws, in plain words, when the model can't be reached or writes nothing. */
export async function writeLyrics(userId: string, options: { theme?: unknown; style?: unknown; seconds?: unknown }): Promise<string> {
  const theme = (typeof options.theme === 'string' ? options.theme.replace(/\s+/g, ' ').trim() : '').slice(0, THEME_LIMIT);
  if (!theme) throw new Error('Say what the song is about first.');
  const style = (typeof options.style === 'string' ? options.style.replace(/\s+/g, ' ').trim() : '').slice(0, PROMPT_LIMIT);
  const seconds = typeof options.seconds === 'number' && Number.isFinite(options.seconds) ? options.seconds : 60;
  const model = BACKGROUND_MODEL;
  const reply = await gpuQueue.add(async () => {
    try {
      return await askOllama({
        model,
        numCtx: OLLAMA_NUM_CTX, // the same size as other jobs, so the model isn't loaded again
        temperature: 0.9,
        think: false,
        numPredict: 700,
        timeoutMs: 3 * 60_000,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Theme: ${theme}\nStyle of the music: ${style || 'not said; choose words that suit most styles'}\nLength: ${Math.round(seconds)} seconds, so write ${shape(seconds)}.` },
        ],
      });
    } catch (err) {
      if (err instanceof ModelError && err.kind === 'unreachable') throw new Error('The lyric writer needs Ollama, and it isn’t running.');
      throw err;
    }
  }, 'high', 'ollama', { userId, model });
  const lyrics = clean(reply.message?.content ?? '');
  if (!lyrics) throw new Error('The lyric writer came back with nothing. Try again, or say a little more about the theme.');
  return lyrics;
}
