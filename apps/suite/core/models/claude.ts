// core/models/claude.ts - Claude (Anthropic's models), as a paid online model for Flickers.
//
// Paid from the $100 of Claude API credit that comes with Gabriel's Claude plan each month. The
// app keeps its own tally (core/models/cloud-budget.ts, the "claude" pot) and refuses new requests once
// the month's limit is reached, so a Flicker stuck in a loop can't use the credit up. When the
// real credit runs out Anthropic refuses requests too; nothing is ever billed beyond it.
//
// The rest of the app talks to models in Ollama's format (core/models/ollama.ts). claudeChat()
// takes that same request, rewrites it for Claude's Messages API, and hands back a response in
// Ollama's format again, whole or in pieces. So the agent loop (features/umbra/server/agent.ts) treats Claude
// like any other online model. Like them, it uses none of this PC's graphics memory.
//
// Setup (once): on claude.ai open Settings > Billing > API credits and link a Console
// organization; make an API key at platform.claude.com; put it in apps/suite/.env as
//   ANTHROPIC_API_KEY=...
// and restart the app.
//
// First worked against the real service on 2026-11-28: Haiku and Sonnet, each asking for the
// calculator tool and using its result. The request rules for these models are in the notes at
// claudeThinking() below.

import 'server-only';
import { CLAUDE_PRICES } from '@/core/models/cloud-prices';
import { CLAUDE_WORKSPACE_ID } from '@/core/models/catalog';
import { limitProblem, record } from '@/core/models/cloud-budget';

const API_URL = (process.env.ANTHROPIC_API_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '');
const API_VERSION = '2023-06-01';
/** The most tokens one reply may be. Thinking counts toward it. */
const MAX_REPLY_TOKENS = 16_000;
/** Stop waiting after this long with nothing finished. */
const TIMEOUT_MS = 15 * 60_000;

const NOT_SET_UP = 'Claude isn’t set up yet. Add ANTHROPIC_API_KEY to apps/suite/.env and restart, or pick a local fish.';
const claudeKey = () => process.env.ANTHROPIC_API_KEY?.trim() || null;
/** The Console workspace to bill, for a key that isn't tied to one (core/models/catalog.ts). */
const claudeWorkspace = () => process.env.ANTHROPIC_WORKSPACE_ID?.trim() || CLAUDE_WORKSPACE_ID;
/** Why Claude can't be used right now, or null when it can: no key, or the monthly limit is used up. */
export const claudeProblem = () => (claudeKey() ? limitProblem('claude') : NOT_SET_UP);

// ------------------------------------------------------------------ Ollama's format, as used here

interface OllamaMessage {
  role: string;
  content?: string;
  /** Photos, as base64 JPEGs. */
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[];
}
interface OllamaTool {
  function?: { name?: string; description?: string; parameters?: unknown };
}
export interface ClaudeRequest {
  model: string;
  messages: OllamaMessage[];
  tools?: unknown[];
  /** The Flicker's "Think before answering" switch. */
  think?: boolean;
  /** Send the reply in pieces (so thinking can be shown live) instead of whole. */
  stream?: boolean;
}

// ------------------------------------------------------------------ rewriting the request

type Block = Record<string, unknown>;
interface ClaudeMessage {
  role: 'user' | 'assistant';
  content: Block[];
}

const text = (value: string): Block => ({ type: 'text', text: value });

/**
 * Ollama's messages → Claude's. The differences:
 *  - system messages go in their own field, not in the list;
 *  - a tool request has an id, and its result must name that id. Ollama has no ids, so they are
 *    made up here, the same way every time: results follow their requests in order;
 *  - tool results are sent as the user; and the list must start with the user.
 */
function toClaudeMessages(messages: OllamaMessage[]): { system: string; messages: ClaudeMessage[] } {
  const system: string[] = [];
  const out: ClaudeMessage[] = [];
  /** Ids of tool requests still waiting for their result. */
  let waiting: string[] = [];
  let made = 0;

  const add = (role: 'user' | 'assistant', blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  /** Every tool request needs a result before anything else is said. */
  const settle = () => {
    if (!waiting.length) return;
    add('user', waiting.map((id) => ({ type: 'tool_result', tool_use_id: id, content: '(no result)' })));
    waiting = [];
  };

  for (const m of messages) {
    const said = (m.content ?? '').trim();
    if (m.role === 'system') {
      if (said) system.push(said);
    } else if (m.role === 'tool') {
      const id = waiting.shift();
      if (id) add('user', [{ type: 'tool_result', tool_use_id: id, content: said || '(empty)' }]);
      else if (said) add('user', [text(`Tool result:\n${said}`)]);
    } else if (m.role === 'assistant') {
      settle();
      const blocks: Block[] = said ? [text(said)] : [];
      for (const call of m.tool_calls ?? []) {
        const id = `call_${++made}`;
        let input: unknown = call.function.arguments;
        if (typeof input === 'string') {
          try {
            input = JSON.parse(input || '{}');
          } catch {
            input = {};
          }
        }
        blocks.push({ type: 'tool_use', id, name: call.function.name, input: input && typeof input === 'object' ? input : {} });
        waiting.push(id);
      }
      add('assistant', blocks);
    } else {
      settle();
      const blocks: Block[] = (m.images ?? []).map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }));
      if (said) blocks.push(text(said));
      add('user', blocks);
    }
  }
  settle();
  if (!out.length || out[0].role !== 'user') out.unshift({ role: 'user', content: [text('(The conversation continues.)')] });
  // Claude answers the user: a list that ends with its own words gets a nudge to carry on.
  if (out[out.length - 1].role === 'assistant') out.push({ role: 'user', content: [text('Please continue.')] });
  return { system: system.join('\n\n'), messages: out };
}

const toClaudeTools = (tools: unknown[] = []): Block[] =>
  (tools as OllamaTool[])
    .filter((t) => t.function?.name)
    .map((t) => ({
      name: t.function!.name,
      description: t.function!.description ?? '',
      input_schema: t.function!.parameters ?? { type: 'object', properties: {} },
    }));

/**
 * How much the model thinks. From Anthropic's notes for the 5.5 models (November 2026):
 *  - thinking can't be switched off outright ("disabled" is refused). "between_tools" is the
 *    lightest setting: no thinking before the answer, only short progress notes between tools;
 *  - "adaptive" lets the model decide, and is what the "Think before answering" switch asks for.
 * If Claude turns the setting down, the request is sent once more without it (see claudeChat).
 */
function claudeThinking(model: string, think: boolean): Block | undefined {
  if (think) return { type: 'adaptive' };
  return model.startsWith('claude-sonnet') ? { type: 'between_tools' } : undefined;
}

function requestBody(req: ClaudeRequest, withThinking: boolean): Block {
  const { system, messages } = toClaudeMessages(req.messages);
  const tools = toClaudeTools(req.tools);
  const thinking = withThinking ? claudeThinking(req.model, Boolean(req.think)) : undefined;
  // Marks where the part that repeats from one message to the next ends, so Claude can reuse it
  // at a tenth of the price: the instructions and tools, and the conversation so far.
  const reuse = { cache_control: { type: 'ephemeral' } };
  const lastBlocks = messages[messages.length - 1].content;
  lastBlocks[lastBlocks.length - 1] = { ...lastBlocks[lastBlocks.length - 1], ...reuse };
  return {
    model: req.model,
    max_tokens: MAX_REPLY_TOKENS,
    stream: true,
    ...(system ? { system: [{ ...text(system), ...reuse }] } : {}),
    messages,
    ...(tools.length ? { tools } : {}),
    ...(thinking ? { thinking } : {}),
  };
}

// ------------------------------------------------------------------ sending

/**
 * Send one request. A key made inside a workspace needs nothing more. A key that isn't tied to one
 * is refused until the request names a workspace, so then it is sent again with the id on file.
 */
async function send(key: string, body: Block): Promise<Response> {
  const first = await post(key, body, false);
  if (first.status !== 400 || !claudeWorkspace()) return first;
  const why = await first.clone().text().catch(() => '');
  return /anthropic-workspace-id|scoped to a workspace/i.test(why) ? post(key, body, true) : first;
}

async function post(key: string, body: Block, nameWorkspace: boolean): Promise<Response> {
  try {
    return await fetch(`${API_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        ...(nameWorkspace ? { 'anthropic-workspace-id': claudeWorkspace() } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    if ((err as Error).name === 'TimeoutError') throw new Error('Claude took too long to answer, so the request was stopped.');
    throw new Error('Couldn’t reach Claude. Check the internet connection, or pick a local fish.');
  }
}

/** What Claude said went wrong, in plain words. */
async function problemFrom(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  let detail = raw.slice(0, 300);
  try {
    detail = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? detail;
  } catch {
    // not JSON: keep the text
  }
  if (res.status === 401 || res.status === 403) return 'Claude turned the key down. Check ANTHROPIC_API_KEY in apps/suite/.env.';
  if (/anthropic-workspace-id|scoped to a workspace/i.test(detail)) {
    return 'Claude needs to know which workspace to use. Put its id in CLAUDE_WORKSPACE_ID (apps/suite/config/models.ts), or use an API key made inside a workspace.';
  }
  if (/credit balance/i.test(detail)) return 'Claude says this account has no credit to spend. Either this month’s credit is used up (it comes back with your next billing month), or the monthly credit hasn’t been linked to this Console organization yet (claude.ai > Settings > Billing > API credits). Local fish still work.';
  if (res.status === 429) return 'Claude is being asked too much at once. Wait a minute and try again.';
  if (res.status === 529 || res.status >= 500) return 'Claude’s servers are busy right now. Try again in a moment, or pick a local fish.';
  return `Claude refused the request (${res.status}): ${detail}`;
}

/**
 * Send a chat request (the same body the local Ollama takes) to Claude. The response is in
 * Ollama's format: one JSON object, or with `stream` one JSON object per line as the reply grows.
 * A problem comes back as a response that isn't `ok`, with the reason as its text.
 */
export async function claudeChat(req: ClaudeRequest): Promise<Response> {
  const key = claudeKey();
  if (!key) throw new Error(NOT_SET_UP);
  const overLimit = limitProblem('claude');
  if (overLimit) throw new Error(overLimit);

  let res = await send(key, requestBody(req, true));
  if (res.status === 400) {
    const why = await problemFrom(res.clone());
    // The thinking setting wasn't accepted for this model: ask again with the model's own default.
    if (/thinking/i.test(why)) res = await send(key, requestBody(req, false));
  }
  if (!res.ok || !res.body) return new Response(await problemFrom(res), { status: res.status || 502 });

  const pieces = readClaude(res.body, req.model);
  if (!req.stream) {
    // Wanted whole: put the pieces together first.
    const whole: OllamaPiece = { message: { content: '', thinking: '', tool_calls: [] } };
    try {
      for await (const piece of pieces) {
        whole.message.content += piece.message.content;
        whole.message.thinking += piece.message.thinking;
        whole.message.tool_calls.push(...piece.message.tool_calls);
        if (piece.done) Object.assign(whole, { done: true, done_reason: piece.done_reason, prompt_eval_count: piece.prompt_eval_count, eval_count: piece.eval_count });
      }
    } catch (err) {
      return new Response((err as Error).message, { status: 502 });
    }
    return Response.json(whole);
  }
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const piece of pieces) controller.enqueue(encoder.encode(`${JSON.stringify(piece)}\n`));
      } catch (err) {
        // The agent loop reads a line with `error` as a failed reply.
        controller.enqueue(encoder.encode(`${JSON.stringify({ error: (err as Error).message })}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } });
}

// ------------------------------------------------------------------ reading the reply

interface OllamaPiece {
  message: { content: string; thinking: string; tool_calls: { function: { name: string; arguments: Record<string, unknown> } }[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

interface ClaudeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
interface ClaudeEvent {
  type: string;
  message?: { usage?: ClaudeUsage };
  usage?: ClaudeUsage;
  content_block?: { type: string; name?: string; text?: string; thinking?: string };
  delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string };
  error?: { message?: string };
}

/**
 * Claude sends its reply as a run of small events. This turns them into Ollama-style pieces:
 * thinking and words as they arrive, tool requests once each is complete, and a last piece with
 * why it stopped and how many tokens it used. It also writes down what the reply cost.
 */
async function* readClaude(body: ReadableStream<Uint8Array>, model: string): AsyncGenerator<OllamaPiece> {
  const piece = (part: Partial<OllamaPiece['message']>): OllamaPiece => ({ message: { content: '', thinking: '', tool_calls: [], ...part } });
  const usage: Required<ClaudeUsage> = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const count = (u?: ClaudeUsage) => {
    for (const k of Object.keys(usage) as (keyof ClaudeUsage)[]) if (typeof u?.[k] === 'number') usage[k] = u[k]!;
  };
  let stopReason = '';
  /** The tool request being received: its name, and its arguments as text so far. */
  let tool: { name: string; json: string } | null = null;

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        let event: ClaudeEvent;
        try {
          event = JSON.parse(line.slice(5)) as ClaudeEvent;
        } catch {
          continue;
        }
        if (event.type === 'error') throw new Error(`Claude stopped part-way: ${event.error?.message ?? 'unknown problem'}`);
        if (event.type === 'message_start') count(event.message?.usage);
        if (event.type === 'message_delta') {
          count(event.usage);
          if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
        }
        if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block?.type === 'tool_use') tool = { name: block.name ?? '', json: '' };
          else if (block?.type === 'text' && block.text) yield piece({ content: block.text });
          else if (block?.type === 'thinking' && block.thinking) yield piece({ thinking: block.thinking });
        }
        if (event.type === 'content_block_delta') {
          const d = event.delta;
          if (d?.type === 'text_delta' && d.text) yield piece({ content: d.text });
          else if (d?.type === 'thinking_delta' && d.thinking) yield piece({ thinking: d.thinking });
          else if (d?.type === 'input_json_delta' && tool) tool.json += d.partial_json ?? '';
        }
        if (event.type === 'content_block_stop' && tool) {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(tool.json || '{}') as Record<string, unknown>;
          } catch {
            // cut off mid-request: the loop sees empty arguments and the tool says what's missing
          }
          yield piece({ tool_calls: [{ function: { name: tool.name, arguments: args } }] });
          tool = null;
        }
      }
    }
  } finally {
    recordCost(model, usage);
  }
  const promptTokens = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
  yield {
    ...piece({}),
    done: true,
    // "length" is how the agent loop knows a reply ran out of room and should be continued.
    done_reason: stopReason === 'max_tokens' ? 'length' : 'stop',
    prompt_eval_count: promptTokens,
    eval_count: usage.output_tokens,
  };
}

/** Write down what a reply cost (core/models/cloud-budget.ts). Reused prompt text is cheaper; saving it for reuse costs a little more. */
function recordCost(model: string, usage: Required<ClaudeUsage>): void {
  try {
    const promptTokens = usage.input_tokens + usage.cache_creation_input_tokens + usage.cache_read_input_tokens;
    const prices = CLAUDE_PRICES[model];
    if (!prices || !promptTokens) return;
    const price = prices.long && promptTokens > prices.long.overTokens ? prices.long : prices;
    const usd =
      (usage.input_tokens * price.input +
        usage.cache_creation_input_tokens * price.input * 1.25 +
        usage.cache_read_input_tokens * price.input * 0.1 +
        usage.output_tokens * price.output) /
      1_000_000;
    record('claude', usd, `Claude (${model})`);
  } catch (err) {
    console.warn('[claude] couldn’t record what a reply cost', (err as Error)?.message);
  }
}
