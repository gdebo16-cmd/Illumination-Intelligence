// features/umbra/server/coder-model.ts - the Coder side's brains: two llama-server endpoints on the Alienware
// (primary-80b for deep work, assist-30b for quick fixes). They speak the OpenAI /v1 chat format,
// so this turns the agent's (Ollama-shaped) messages into that and the reply back again.
//
// Setup, in apps/suite/.env (never in code):
//   CODER_PRIMARY_URL=http://<alienware>:8089    CODER_ASSIST_URL=http://<alienware>:8090
//   CODER_API_KEY=...   (the key the llama-servers were started with)
// The system prompts live in features/umbra/config/coder-prompts (copied from the Alienware's llm\prompts).

import 'server-only';
import fs from 'node:fs';
import path from 'node:path';

// The sampler the coding models were tuned with.
const SAMPLER = { temperature: 0.4, top_p: 0.8, top_k: 20, repeat_penalty: 1.1 };
const PROMPT_FILES: Record<string, string> = { 'primary-80b': 'primary-system.txt', 'assist-30b': 'assist-system.txt' };
const TIMEOUT_MS = 15 * 60 * 1000;

const prompts = new Map<string, string>();
/** The coding model's system prompt (the first lines of a coder Flicker's instructions). */
export function coderPrompt(model: string): string {
  const file = PROMPT_FILES[model];
  if (!file) return '';
  let text = prompts.get(file);
  if (text === undefined) {
    try {
      text = fs.readFileSync(path.join(process.cwd(), 'features', 'umbra', 'config', 'coder-prompts', file), 'utf8').trim();
    } catch {
      text = '';
    }
    prompts.set(file, text);
  }
  return text;
}

function endpoint(model: string): { base: string; key: string | null } {
  const raw = (model === 'primary-80b' ? process.env.CODER_PRIMARY_URL : process.env.CODER_ASSIST_URL)?.trim().replace(/\/+$/, '');
  if (!raw) {
    throw new Error('The coding models aren\u2019t set up yet. Add CODER_PRIMARY_URL, CODER_ASSIST_URL and CODER_API_KEY to apps/suite/.env and restart.');
  }
  return { base: raw.endsWith('/v1') ? raw : `${raw}/v1`, key: process.env.CODER_API_KEY?.trim() || null };
}

interface InCall { function: { name: string; arguments: Record<string, unknown> | string } }
interface InMessage { role: string; content: string; tool_calls?: InCall[]; tool_name?: string }
export interface CoderReply {
  done_reason?: string;
  prompt_eval_count?: number;
  message: { content: string; tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[] };
}

// Ollama keeps a tool call's arguments as an object and links a result by position; the OpenAI
// format wants JSON text and an id on each call that its result repeats.
function toOpenAi(messages: InMessage[]) {
  const pending: string[] = [];
  let n = 0;
  return messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const calls = m.tool_calls.map((c) => {
        const id = `call_${n++}`;
        pending.push(id);
        const args = c.function.arguments;
        return { id, type: 'function', function: { name: c.function.name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) } };
      });
      return { role: 'assistant', content: m.content || null, tool_calls: calls };
    }
    if (m.role === 'tool') {
      const id = pending.shift();
      // A result whose request was folded away: keep what it said as plain text.
      return id ? { role: 'tool', tool_call_id: id, content: m.content } : { role: 'user', content: `Tool result${m.tool_name ? ` (${m.tool_name})` : ''}:\n${m.content}` };
    }
    return { role: m.role, content: m.content };
  });
}

/** Ask a coding model for its next move. Same answer shape as the agent reads from Ollama. */
export async function coderChat(model: string, messages: InMessage[], tools: unknown[], maxTokens?: number, sampler?: Partial<typeof SAMPLER>): Promise<CoderReply> {
  const { base, key } = endpoint(model);
  let res: Response;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages: toOpenAi(messages),
        ...(tools.length ? { tools } : {}),
        stream: false,
        // llama-server: reuse the KV cache for the shared start of the prompt (system prompt, older turns).
        cache_prompt: true,
        ...SAMPLER,
        ...(sampler ?? {}),
        ...(maxTokens ? { max_tokens: maxTokens } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Couldn\u2019t reach the ${model} coding model. Is its llama-server running on the Alienware?`);
  }
  if (res.status === 401 || res.status === 403) throw new Error('The coding model turned the key down. Check CODER_API_KEY in apps/suite/.env.');
  if (!res.ok) throw new Error(`Coding model error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as {
    choices?: { finish_reason?: string; message?: { content?: string | null; tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[];
    usage?: { prompt_tokens?: number };
  };
  const choice = data.choices?.[0];
  const calls = (choice?.message?.tool_calls ?? []).flatMap((c) => {
    if (!c.function?.name) return [];
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(c.function.arguments || '{}');
      if (parsed && typeof parsed === 'object') args = parsed as Record<string, unknown>;
    } catch {}
    return [{ function: { name: c.function.name, arguments: args } }];
  });
  return {
    done_reason: choice?.finish_reason === 'length' ? 'length' : 'stop',
    prompt_eval_count: data.usage?.prompt_tokens,
    message: { content: choice?.message?.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) },
  };
}
