// core/models/ollama.ts - the ONE place the app sends work to the local Ollama.
//
// Every chat, summary, memory job and creator that asks a local model goes through here, so they
// all get the same address, the same "stay loaded" setting, the same time limit and the same
// error wording. Callers still decide WHEN a request runs (the GPU queue, core/queue/queue.ts); this
// file only sends it.
//
//   askOllama(...)    send a request and get the whole reply back. Throws if anything goes wrong.
//   ollamaChat(...)   the same request, but hands back the raw response, for callers that read the
//                     reply a piece at a time (Umbra's live thinking, features/umbra/server/agent.ts) or want
//                     to read a failure's text themselves.
//   ollamaEmbed(...)  turn texts into embeddings (core/chat/memory.ts).
//
// Cloud models do not come through here: see core/models/cloud-model.ts.

import 'server-only';
import { thinkSetting } from '@/core/models/catalog';
import { OLLAMA_KEEP_ALIVE, OLLAMA_URL } from '@/core/queue/queue';

/**
 * How long one request may take before it is stopped. Without a limit, a request Ollama never
 * answers would hold the graphics-card line (core/queue/queue.ts) forever, and every job behind it with
 * it. Set OLLAMA_TIMEOUT_MS in apps/suite/.env to change it.
 */
export const CHAT_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS) || 15 * 60_000;
const EMBED_TIMEOUT_MS = 2 * 60_000;

/** Why a request to Ollama failed. `kind` lets a caller tell "not running" from "too slow". */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly kind: 'unreachable' | 'timeout' | 'refused',
    /** The HTTP status, when Ollama answered with an error. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}

export interface ChatRequest {
  model: string;
  messages: unknown[];
  /** The context window. Keep it the same as the chat's: Ollama loads a model again when it changes. */
  numCtx: number;
  /**
   * Think before answering? true or false is turned into what this model understands
   * (thinkSetting in core/models/catalog.ts). Leave it out to say nothing and keep the model's default.
   */
  think?: boolean;
  /** Tools the model may call (Ollama's "function" format). */
  tools?: unknown[];
  /** A JSON schema the answer must fit. */
  format?: unknown;
  temperature?: number;
  /** The most tokens the reply may be. */
  numPredict?: number;
  /** true: the reply arrives a piece at a time (ollamaChat only). */
  stream?: boolean;
  /** Stop after this long. Default: CHAT_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Stop when this says so (the person pressed Stop). Ollama then stops writing and frees the card. */
  signal?: AbortSignal;
}

/** A whole (not streamed) reply from Ollama's chat endpoint. */
export interface ModelReply {
  message?: {
    content?: string;
    thinking?: string;
    tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[];
  };
  /** Why the model stopped: "stop" when it finished, "length" when it ran out of room. */
  done_reason?: string;
  /** How many tokens the prompt was. */
  prompt_eval_count?: number;
}

const minutes = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m <= 1 ? 'a minute' : `${m} minutes`;
};

/** POST to Ollama. Throws a ModelError when it can't be reached or doesn't answer in time. */
async function post(path: string, body: unknown, timeoutMs: number, stop?: AbortSignal): Promise<Response> {
  try {
    return await fetch(`${OLLAMA_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: stop ? AbortSignal.any([AbortSignal.timeout(timeoutMs), stop]) : AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const error = err as Error & { cause?: { code?: string } };
    if (stop?.aborted) throw new ModelError('Stopped.', 'refused');
    if (error.name === 'TimeoutError') {
      throw new ModelError(`Ollama took longer than ${minutes(timeoutMs)} to answer, so the request was stopped.`, 'timeout');
    }
    // Node's own limit: a reply that isn't streamed must START arriving within 5 minutes.
    if (/TIMEOUT/.test(error.cause?.code ?? '')) {
      throw new ModelError('Ollama took more than 5 minutes to start answering, so the request was stopped.', 'timeout');
    }
    // "(fetch failed)" is kept in the text on purpose: several pages look for it to say
    // "Ollama isn't running" (features/umbra/server/runs.ts, features/umbra/server/tasks.ts, app/api/aegis/suggest).
    throw new ModelError('Couldn’t reach Ollama. Is it running? (fetch failed)', 'unreachable');
  }
}

/**
 * Send a chat request and hand back Ollama's raw response. A response that isn't `ok` is NOT
 * thrown here: the caller reads it (Umbra asks again when a model says it can't think).
 */
export function ollamaChat(request: ChatRequest): Promise<Response> {
  const { model, messages, numCtx, think, tools, format, temperature, numPredict, stream = false, timeoutMs = CHAT_TIMEOUT_MS, signal } = request;
  return post(
    '/api/chat',
    {
      model,
      messages,
      stream,
      ...(think === undefined ? {} : thinkSetting(model, think)),
      ...(tools?.length ? { tools } : {}),
      ...(format === undefined ? {} : { format }),
      options: {
        num_ctx: numCtx,
        ...(numPredict ? { num_predict: numPredict } : {}),
        ...(temperature === undefined ? {} : { temperature }),
      },
      // Stay loaded a while for the next message (core/queue/queue.ts).
      keep_alive: OLLAMA_KEEP_ALIVE,
    },
    timeoutMs,
    signal,
  );
}

/** The text Ollama put in a failed response, as one error. The status stays in the message: the GPU queue looks for "500". */
export async function refused(res: Response): Promise<ModelError> {
  const detail = (await res.text().catch(() => '')).slice(0, 300);
  return new ModelError(`Ollama error ${res.status}${detail ? `: ${detail}` : ''}`, 'refused', res.status);
}

/** Send a chat request and get the whole reply. Throws a ModelError if Ollama can't be reached, is too slow, or answers with an error. */
export async function askOllama(request: Omit<ChatRequest, 'stream'>): Promise<ModelReply> {
  const res = await ollamaChat({ ...request, stream: false });
  if (!res.ok) throw await refused(res);
  return (await res.json()) as ModelReply;
}

/** Turn texts into embeddings, one list of numbers per text. */
export async function ollamaEmbed(request: { model: string; input: string[]; options?: Record<string, unknown>; timeoutMs?: number }): Promise<number[][]> {
  const { model, input, options, timeoutMs = EMBED_TIMEOUT_MS } = request;
  const res = await post('/api/embed', { model, input, ...(options ? { options } : {}) }, timeoutMs);
  if (!res.ok) throw await refused(res);
  return ((await res.json()) as { embeddings: number[][] }).embeddings;
}
