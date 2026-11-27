// lib/creators/code.ts - "creative code" capability: a Flicker hands a creative coding job (a Lottie
// animation, an SVG, a GLSL shader, CSS) to a local Ollama model on the Raider and gets back TEXT.
// It is a creative tool only: no repo, shell or file access, and nothing is written anywhere.
// Creator's Paradise "Flicker tools that use the code model" lands here.
//
// These jobs stay off the Alienware (primary-80b / assist-30b) so a Coder Flicker's run is not slowed.

import { jobModel } from '@/config/job-models';
import { thinkSetting } from '@/config/models';
import { gpuQueue, OLLAMA_CHAT_NUM_CTX, OLLAMA_KEEP_ALIVE, OLLAMA_URL } from '@/lib/queue';
import { params, str, type Capability } from './contract';

const FORMATS: Record<string, string> = {
  lottie: 'a complete Lottie animation as one valid JSON object',
  svg: 'one complete, valid SVG document',
  glsl: 'a complete GLSL fragment shader (WebGL2, #version 300 es) with a main() and uniforms for time and resolution',
  css: 'plain CSS (keyframes if it animates)',
  other: 'the requested code',
};

export const creativeCode: Capability = {
  app: 'suite',
  toolName: 'creative_code',
  jobKind: 'code_quick',
  description:
    'Ask a local model on this PC to write creative code for an asset: a Lottie animation (JSON), an SVG, a GLSL shader or CSS animation. Returns the code as text for you to show the user. It cannot touch files or run anything. Use depth "deep" only for hard jobs (slower).',
  parameters: params(
    {
      format: { type: 'string', enum: Object.keys(FORMATS) },
      brief: { type: 'string', description: 'What it should look like or do: colors, motion, size, loop, mood.' },
      depth: { type: 'string', enum: ['quick', 'deep'], description: 'quick (default) or deep.' },
      model: { type: 'string', description: 'Optional local model override; only the allowed Raider models are used.' },
    },
    ['format', 'brief'],
  ),
  label: (a) => `Writing ${str(a.format) || 'creative'} code`,
  run: async (a, ctx) => {
    const brief = str(a.brief);
    if (!brief) throw new Error('No brief given.');
    const format = FORMATS[str(a.format)] ? str(a.format) : 'other';
    const model = jobModel(str(a.depth) === 'deep' ? 'code_deep' : 'code_quick', a.model);
    const reply = await gpuQueue.add(async () => {
      const res = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content:
                `You write creative code for visual assets. Output ONLY ${FORMATS[format]} in one fenced code block, then at most two sentences on how to use it. ` +
                'No file paths, no shell commands, no repo advice. Keep it self-contained and valid.',
            },
            { role: 'user', content: brief },
          ],
          stream: false,
          ...thinkSetting(model, false),
          options: { num_ctx: OLLAMA_CHAT_NUM_CTX, num_predict: 4096, temperature: 0.4 },
          keep_alive: OLLAMA_KEEP_ALIVE,
        }),
      });
      if (!res.ok) throw new Error(`Ollama error ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return (await res.json()) as { message?: { content?: string } };
    }, ctx.priority ?? 'high', 'ollama', { userId: ctx.userId, model });
    const text = (reply.message?.content ?? '').trim();
    if (!text) throw new Error('The model sent nothing back.');
    return { output: text.slice(0, 14000), summary: `${format} from ${model}`, detail: text.slice(0, 14000) };
  },
};
