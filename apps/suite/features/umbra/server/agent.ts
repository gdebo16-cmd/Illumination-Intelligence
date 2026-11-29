// features/umbra/server/agent.ts — the "agent loop": how a bot thinks, uses tools, and answers.
//
//   1. Send the model the conversation, plus descriptions of the tools it may use.
//   2. If it answers with text: done.
//   3. If it asks to use tools: run them, add the results to the conversation, go back to 1.
//
// A bot gets at most MAX_ROUNDS of tool use per message, so it can't loop forever.
//
// With "Think before answering" switched on, the model reasons before each of those steps, and
// its thinking is shown in the chat as it happens: one "Thinking" step per round.

import 'server-only';
import crypto from 'node:crypto';
import { gpuQueue, OLLAMA_CHAT_NUM_CTX, OLLAMA_NUM_CTX, OLLAMA_URL } from '@/core/queue/queue';
import { ollamaChat } from '@/core/models/ollama';
import type { ToolId } from '@/features/umbra/config/umbra';
import { RECALL_RESERVE_CHARS } from '@/core/chat/chat-memory';
import { PHOTO_CONTEXT_CHARS } from '@/core/chat/chat-images';
import { AUTO_MODEL, CLOUD_MODEL, canThink, isClaudeModel, isCloudModel, thinkSetting } from '@/core/models/catalog';
import { claudeChat } from '@/core/models/claude';
import { chooseLocalModel } from '@/core/models/auto-model';
import { autoCloudModel, cloudChat, pickCloudModel } from '@/core/models/cloud-model';
import { isCoderModel } from '@/features/umbra/config/umbra';
import { coderChat } from './coder-model';
import { toolsFor } from './tools';
import { FIND_TOOLS, makeToolMenu } from './tool-finder';
import { JOB_NOTE_TOOL, makeJobNotes, notesFromSteps } from './job-notes';
import type { AgentStep, ToolContext, ToolDef } from './types';

/** 'high' for live chat; 'low' for background tasks, so they never make a chat wait. */
type Priority = 'high' | 'low';

const MAX_ROUNDS = 28;
// Everyday Flickers used to stop after 10 tool rounds; they now get the same room as Coder mode.
const MAX_ROUNDS_CODE = 28;
// Claude holds a plan over far more steps than the local models, so it may go further before stopping to check in.
const MAX_ROUNDS_CLAUDE = 60;
// Read/list/search rounds cannot use the whole budget; the last ACTION_RESERVE rounds stay for edits and commands.
const MAX_READ_ROUNDS = 14;
const ACTION_RESERVE = 2;
const MAX_REPEAT_REFUNDS = 2;
const MAX_ACTION_EXT = 2;

// Smaller models often stop to say what they're about to do ("Let me check the tests now.")
// without doing it, which ends the run. When a reply sounds like that, the bot is told to go on,
// this many times at most per message.
const MAX_NUDGES = 3;
const NUDGE_PROMPT =
  'Go on: do that now with your tools instead of describing it. Keep working until the whole job is done. ' +
  'If you are actually finished, or you truly need a decision from the user, reply with only the word DONE.';
/** The last lines of a reply that announce more work instead of finishing. */
const ANNOUNCES_MORE =
  /\b(let me|let's|i'll|i will|i'm going to|i am going to|i'm now|i am now|now i|next,? i|i need to|i should|going to (now )?(check|look|run|read|search|open|write|fix|try)|one moment|hang tight|stand by|working on it)\b/i;
/** Wording that means the bot is done or waiting on the user, so it shouldn't be pushed on. */
const WAITS_ON_USER =
  /\?\s*$|\b(let me know|if you('d| would)? like|would you like|do you want|shall i|should i|want me to|your (call|decision|approval)|once you|when you('re| are) ready|approve)\b/i;

/** Whether a reply ends by announcing work it then didn't do. */
function announcesMoreWork(text: string): boolean {
  const tail = text.trim().split(/\n+/).slice(-2).join(' ').slice(-400);
  if (!tail) return false;
  return ANNOUNCES_MORE.test(tail) && !WAITS_ON_USER.test(tail);
}

/** Said on the last round, when the tools are taken away. */
const LAST_ROUND_PROMPT =
  'You have used all your steps for this message, so stop using tools now. Tell the user what you got done, ' +
  'what is still left, and that they can say "continue" for you to pick it back up.';
const ASKS_TO_CONTINUE =
  /\b(say|type|ask(?:\s+me)?(?:\s+to)?)\s+["']?continue\b|\bpick (it|this|the work) back up\b|\bask me to go on\b/i;
/** Why this reply is waiting for the user to say continue, or undefined if the job just finished. */
function continueReason(lastRound: boolean, stillCut: boolean, answer: string): string | undefined {
  if (lastRound) return 'It used all its steps. Say continue to pick it back up.';
  if (stillCut) return 'The reply was cut off. Say continue to go on.';
  if (ASKS_TO_CONTINUE.test(answer)) return 'It asked you to continue.';
  return undefined;
}
const REPEAT_READ_PROMPT =
  'You already have that result (a short summary is above). Do not read or list the same path again. ' +
  'Act now: use host_edit, host_write, host_run, or host_git to make the change, or host_search if you still need to find something new.';
const SAME_LOOK_PROMPT =
  'You kept asking for something you already have, and it has not changed, so this reply ends here and you have no tools left in it. ' +
  'Answer the user now, in a few plain sentences, and be exact: say which changes you really made with a tool in this reply (if none, say none), and what is still to do. ' +
  'Do not describe a change you did not make with a tool. Do not write out a plan, a document or a brief yourself. Offer to carry on if they say so.';
/**
 * What the person reads if, stopped that way, the model then says nothing at all: what it did get
 * done (from its steps, so nothing is made up), and that it stopped.
 */
function sameLookReply(steps: AgentStep[], tools: Map<string, ToolDef>): string {
  const did = steps
    // What it changed or made, not what it only looked at.
    .filter((s) => s.status === 'done' && s.summary && !['thinking', 'note', 'resume', JOB_NOTE_TOOL].includes(s.tool) && !tools.get(s.tool)?.readOnly)
    .map((s) => `- ${s.summary}`);
  const unique = [...new Set(did)];
  return unique.length
    ? `Here is what I did:\n${unique.join('\n')}\n\nThen I kept checking the same thing over and over, so I stopped there. Tell me if anything is missing.`
    : 'I kept looking at the same thing without getting any further, so I stopped there. Tell me what you’d like next and I’ll pick it up.';
}
const ACTION_RESERVE_PROMPT =
  'You have only a few steps left. Do not read or list files you already have. Use host_edit, host_write, host_run, or host_git to do the work, then report what you changed.';
const ACTION_CONTINUE_PROMPT =
  'That was a plan, a recap, or a tool request written as text, so nothing ran. Use a real tool call now (host_edit, host_write, host_run, host_git, or host_search) and do the next step of the job. Do not only describe what you will do.';
const READ_BUDGET_PROMPT =
  'You have used your look-around budget for this message. Use host_edit, host_write, host_run, or host_git now. Do not read or list again unless an edit failed.';
const STUCK_PROMPT =
  'The same typecheck errors have come back three times with no progress. Stop this item now. In your reply, say what is still wrong and what you already tried. Do not call more tools or edit the same imports again.';

// Tools whose results are long (web pages, files, command output) need the large context window.
// A Flicker without them only talks, so it gets the small one and uses less graphics memory.
const READING_TOOLS: ToolId[] = ['web_search', 'research', 'read_webpage', 'code', 'host', 'tutor'];
/**
 * A Flicker that works on code gets a bigger window on a model small enough to leave room for it
 * on the 16 GB card. Before any Ollama job runs here the GPU queue clears ComfyUI's models off the
 * card (core/queue/queue.ts), so the card is free; what decides it is the model's own size. Bigger
 * models (Devstral, gpt-oss, qwen3-coder) already fill the card and stay at OLLAMA_NUM_CTX.
 * Set OLLAMA_CODE_NUM_CTX in apps/suite/.env to change it (OLLAMA_CODE_NUM_CTX=16384 turns it off).
 */
const OLLAMA_CODE_NUM_CTX = Math.max(Number(process.env.OLLAMA_CODE_NUM_CTX) || 32768, OLLAMA_NUM_CTX);
/** Models up to this size on disk (≈ on the card) get the coder window. gemma4:12b is 8 GB. */
const CODE_WINDOW_MAX_MODEL_BYTES = 10e9;

// Each local model's size, from Ollama's list (refreshed every 10 minutes, in the background).
const gm = globalThis as unknown as { umbraModelSizes?: { at: number; sizes: Map<string, number> } };
const modelSizes = (gm.umbraModelSizes ??= { at: 0, sizes: new Map() });
function refreshModelSizes(): void {
  if (Date.now() - modelSizes.at < 10 * 60_000) return;
  modelSizes.at = Date.now();
  fetch(`${OLLAMA_URL}/api/tags`)
    .then((res) => res.json() as Promise<{ models?: { name: string; size: number }[] }>)
    .then(({ models = [] }) => {
      modelSizes.sizes = new Map(models.map((m) => [m.name, m.size]));
    })
    .catch(() => {
      modelSizes.at = 0; // try again next time
    });
}
refreshModelSizes();
const modelBytes = (model: string): number | undefined => {
  refreshModelSizes();
  return modelSizes.sizes.get(model.includes(':') ? model : `${model}:latest`);
};

/**
 * The context window a bot with these tools runs in. With `model` (the one it really runs on), a
 * coder on a small enough local model gets the bigger coder window. Without it, or for "auto"
 * before a model is picked, the normal window: so room planned ahead of time is never too much.
 */
export const numCtxFor = (toolIds: ToolId[], model?: string): number => {
  if (!toolIds.some((id) => READING_TOOLS.includes(id))) return OLLAMA_CHAT_NUM_CTX;
  const codes = toolIds.includes('code') || toolIds.includes('host') || toolIds.includes('tutor');
  if (codes && model && model !== AUTO_MODEL && !isCloudModel(model)) {
    const bytes = modelBytes(model);
    if (bytes !== undefined && bytes <= CODE_WINDOW_MAX_MODEL_BYTES) return OLLAMA_CODE_NUM_CTX;
  }
  return OLLAMA_NUM_CTX;
};

// ------------------------------------------------------------------ keeping inside the window
//
// Ollama refuses a request that doesn't fit the window ("exceeds the available context size"), and
// a reply that runs into the end of the window is cut off. So before every request the whole
// prompt is measured: the system prompt, the chat, tool requests (with their arguments), tool
// results, thinking, AND the tool descriptions, which on a Flicker with many tools are thousands
// of tokens on their own. Room for the answer is always kept free.

/** Characters per token until a model has told us its real count (code and JSON run short). */
const DEFAULT_CHARS_PER_TOKEN = 2.5;
/** Room always kept free for the answer (thinking goes in the same room). */
const ANSWER_ROOM_TOKENS = 2048;
const ANSWER_ROOM_THINKING_TOKENS = 4096;
/** The most a reply may be, in tokens (never more than the room that's left). */
const MAX_PREDICT_TOKENS = 4096;
/** All the tool results of one round together may take at most this share of the window. */
const ROUND_TOOL_SHARE = 0.25;
/** Above this share of the window, older rounds are folded into the work log… */
const FOLD_AT_SHARE = 0.6;
/** …keeping this many of the newest rounds word for word. */
const KEEP_ROUNDS = 2;
/** What an older tool result is cut down to when room is needed. */
const SHORT_TOOL_CHARS = 400;
/** A 400 for a prompt that's too long is retried this many times, each time with less in it. */
const MAX_OVERFLOW_RETRIES = 2;
/** Temperature for Flickers that work on code (lower = sticks closer to what it read). */
const CODE_TEMPERATURE = 0.3;

// Each local model's real characters per token, learned from the prompt_eval_count Ollama sends
// back with every reply (it counts the whole prompt, cached part included). Kept for the process.
const g = globalThis as unknown as { umbraCharsPerToken?: Map<string, number> };
const learned: Map<string, number> = (g.umbraCharsPerToken ??= new Map());

/** Characters per token for a model: what it has shown so far, with a margin, or the safe default. */
export const charsPerToken = (model?: string): number => (model && learned.get(model)) || DEFAULT_CHARS_PER_TOKEN;

/** Learn a model's characters per token from a prompt of `chars` characters that was `tokens` tokens. */
function learnRatio(model: string, chars: number, tokens: number | undefined): void {
  if (!tokens || tokens < 50 || chars < 500) return;
  // 8% margin, and never trust it past 4 (or below 1.5).
  const ratio = Math.min(4, Math.max(1.5, (chars / tokens) * 0.92));
  const before = learned.get(model);
  // A count that says we were too generous is taken at once; a kinder one only halfway.
  learned.set(model, before === undefined || ratio < before ? ratio : (before + ratio) / 2);
}

/** Size of the tool descriptions, as sent. */
const schemaCharsOf = (schemas: unknown[]): number => (schemas.length ? JSON.stringify(schemas).length : 0);
/** The tool descriptions for these tools (delegation tools added by runs.ts come on top: DELEGATION_SCHEMA_CHARS). */
export const toolSchemaChars = (toolIds: ToolId[]): number => schemaCharsOf([...toolsFor(toolIds).values()].map((t) => t.schema));
const DELEGATION_SCHEMA_CHARS = 1800;

/** Every part of a message that ends up in the prompt, in characters. */
function messageChars(m: ChatMessage): number {
  return (
    12 + // the role markers around it
    m.content.length +
    (m.thinking?.length ?? 0) +
    (m.tool_calls?.length ? JSON.stringify(m.tool_calls).length : 0) +
    (m.images?.length ?? 0) * PHOTO_CONTEXT_CHARS
  );
}
const totalChars = (messages: ChatMessage[]): number => messages.reduce((n, m) => n + messageChars(m), 0);

/** The context window a bot with these tools runs in (exported above as numCtxFor). */
const answerRoom = (think: boolean) => (think ? ANSWER_ROOM_THINKING_TOKENS : ANSWER_ROOM_TOKENS);

/**
 * How many characters of earlier chat a bot with these tools reads, next to a character sheet
 * `promptChars` long. Everything else that shares the window is taken off first: the tool
 * descriptions, room for the answer (more when it thinks), and what recall adds. A bot with tools
 * keeps half of what's left for what its tools bring back.
 */
export const botHistoryBudget = (
  toolIds: ToolId[],
  promptChars: number,
  think = false,
  options: { model?: string } = {},
): number => {
  const ids = toolIds;
  const numCtx = numCtxFor(ids, options.model);
  const cpt = charsPerToken(options.model);
  const fixedChars = promptChars + RECALL_RESERVE_CHARS + (ids.length ? toolSchemaChars(ids) + DELEGATION_SCHEMA_CHARS : 0);
  const freeTokens = numCtx - answerRoom(think) - Math.ceil(fixedChars / cpt);
  return Math.max(2000, Math.floor(freeTokens * cpt * (ids.length ? 0.5 : 1)));
};

/** Cut text to `max` characters, saying that it was cut. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[…cut: ${text.length - max} more characters left out to save room.]`;
}

/** One line, at most `max` characters. */
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

const WORK_LOG_HEAD =
  '(Work log: earlier steps of this job, shortened to save room. Their full results are no longer here; ' +
  'run a tool again only if you need the exact text.)';

/**
 * Where this run's own work starts: the first tool request, tool result or work log after the
 * system prompt. Everything before it is the chat (and the message being answered).
 */
function workStart(messages: ChatMessage[]): number {
  const i = messages.findIndex((m, k) => k > 0 && (Boolean(m.tool_calls?.length) || m.role === 'tool' || m.workLog));
  return i < 0 ? messages.length : i;
}

/** This run's rounds: each tool request with its results (other messages are rounds of their own). */
function roundsOf(messages: ChatMessage[], from: number): { start: number; end: number }[] {
  const rounds: { start: number; end: number }[] = [];
  let i = from;
  while (i < messages.length) {
    const start = i;
    i++;
    if (messages[start].tool_calls?.length) while (i < messages.length && messages[i].role === 'tool') i++;
    rounds.push({ start, end: i });
  }
  return rounds;
}

/** One work-log line for a folded round. */
function foldLine(slice: ChatMessage[]): string {
  const head = slice[0];
  if (head.workLog) return head.content.replace(WORK_LOG_HEAD, '').trim();
  if (head.tool_calls?.length) {
    const results = slice.slice(1);
    return head.tool_calls
      .map((c, k) => {
        // Job notes are pinned on their own (job-notes.ts); logging them here too would only repeat them.
        if (c.function.name === JOB_NOTE_TOOL) return '';
        const args = oneLine(JSON.stringify(c.function.arguments ?? {}), 140);
        const out = results[k] ? oneLine(results[k].content, 160) : '(no result)';
        return `- ${c.function.name} ${args} → ${out}`;
      })
      .filter(Boolean)
      .join('\n');
  }
  if (head.role === 'assistant' && head.content.trim()) return `- You said: ${oneLine(head.content, 200)}`;
  return ''; // nudges and the like carry nothing worth keeping
}

/**
 * Fold every round of this run's work except the newest `keep` into one work-log message, in
 * place. Returns true if anything was folded.
 */
function foldRounds(messages: ChatMessage[], keep: number): boolean {
  const from = workStart(messages);
  const rounds = roundsOf(messages, from);
  // The work log itself counts as a round; folding it into itself changes nothing.
  const foldable = rounds.slice(0, Math.max(0, rounds.length - keep));
  if (foldable.length === 0 || (foldable.length === 1 && messages[foldable[0].start].workLog)) return false;
  const lines = foldable
    .map((r) => foldLine(messages.slice(r.start, r.end)))
    .filter(Boolean)
    .join('\n');
  // Keep the log itself from taking over the window: oldest lines go first.
  const body = lines.length > 2500 ? `…\n${lines.slice(-2500).replace(/^[^\n]*\n/, '')}` : lines;
  const log: ChatMessage = { role: 'user', content: `${WORK_LOG_HEAD}\n${body}`, workLog: true };
  const first = foldable[0].start;
  const last = foldable[foldable.length - 1].end;
  messages.splice(first, last - first, log);
  return true;
}

/**
 * Make the conversation fit in `budget` tokens (tool descriptions `fixedChars` on top), in place,
 * taking away the least useful first:
 *   1. old thinking (only the conclusions matter),
 *   2. older tool results, cut to a few hundred characters,
 *   3. older rounds, folded into the work log (newest `keep` rounds stay word for word),
 *   4. fewer rounds kept, then the newest results shortened,
 *   5. the oldest chat messages.
 */
function fitPrompt(messages: ChatMessage[], budget: number, cpt: number, fixedChars: number, keep = KEEP_ROUNDS): void {
  const fits = () => Math.ceil((totalChars(messages) + fixedChars) / cpt) <= budget;
  if (fits()) return;

  const lastAssistant = messages.map((m) => m.role).lastIndexOf('assistant');
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].thinking && i !== lastAssistant) messages[i] = { ...messages[i], thinking: undefined };
  }
  if (fits()) return;
  if (messages[lastAssistant]?.thinking) messages[lastAssistant] = { ...messages[lastAssistant], thinking: undefined };
  if (fits()) return;

  const shortenOlder = (keepRounds: number) => {
    const rounds = roundsOf(messages, workStart(messages));
    for (const r of rounds.slice(0, Math.max(0, rounds.length - keepRounds))) {
      for (let i = r.start; i < r.end; i++) {
        if (messages[i].role === 'tool' && messages[i].content.length > SHORT_TOOL_CHARS) {
          messages[i] = { ...messages[i], content: clip(messages[i].content, SHORT_TOOL_CHARS) };
        }
      }
    }
  };
  shortenOlder(keep);
  if (fits()) return;
  for (let k = keep; k >= 1; k--) {
    foldRounds(messages, k);
    if (fits()) return;
  }

  // Still too big: the newest results themselves get shorter, by as much as needed.
  const over = totalChars(messages) + fixedChars - budget * cpt;
  const newest = messages.map((m, i) => (m.role === 'tool' && !m.workLog ? i : -1)).filter((i) => i >= 0);
  const toolChars = newest.reduce((n, i) => n + messages[i].content.length, 0);
  if (toolChars > 0 && over > 0) {
    const keepShare = Math.max(0, 1 - over / toolChars);
    for (const i of newest) {
      const max = Math.max(SHORT_TOOL_CHARS, Math.floor(messages[i].content.length * keepShare));
      if (messages[i].content.length > max) messages[i] = { ...messages[i], content: clip(messages[i].content, max) };
    }
  }
  if (fits()) return;

  // Last: the oldest chat messages (never the system prompt or the message being answered).
  while (!fits() && workStart(messages) - 1 > 1) messages.splice(1, 1);
}

// When the window fills up part-way through a reply, Ollama stops and says why ("length"). The bot
// is then asked to go on from where it stopped, this many times at most, before the reply is kept
// as it is, marked as cut off.
const MAX_CONTINUES = 2;
const CONTINUE_PROMPT =
  'Your reply was cut off. Continue exactly where you stopped, without repeating anything or starting over.';
const CUT_OFF_NOTE = '\n\n_(This reply was cut off: it ran out of room. Ask me to go on.)_';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
  /** Photos for a model that can see: the pictures themselves, as base64 text (core/chat/chat-images.ts). */
  images?: string[];
  /** The model's own reasoning, handed back to it while it is still working on the same message. */
  thinking?: string;
  /** This run's work log (older rounds folded to save room). Not sent to Ollama. */
  workLog?: boolean;
}

interface OllamaReply {
  /** Why the model stopped: "stop" when it finished, "length" when it ran out of room. */
  done_reason?: string;
  /** How many tokens the prompt was (all of it, cached part included). */
  prompt_eval_count?: number;
  message?: {
    content?: string;
    thinking?: string;
    tool_calls?: { function: { name: string; arguments: Record<string, unknown> | string } }[];
  };
}

/**
 * Ask the model for its next move. With `onThinking`, the model thinks first and the answer is
 * read as it arrives, so the thinking can be shown live: `onThinking` gets all the thinking so far,
 * again and again as it grows.
 */
async function askModel(
  model: string,
  messages: ChatMessage[],
  tools: unknown[],
  numCtx: number,
  priority: Priority,
  userId: string,
  onThinking?: (thinking: string) => void,
  /** The most tokens the reply may be (local models only). */
  numPredict?: number,
  /** How adventurous the model is; unset keeps the model's own default. */
  temperature?: number,
  /** The person pressed Stop: a local model stops writing at once. */
  signal?: AbortSignal,
): Promise<OllamaReply> {
  // The Coder side's models run on the Alienware (features/umbra/server/coder-model.ts), not through Ollama or this PC's GPU queue.
  if (isCoderModel(model)) return coderChat(model, messages.map(({ workLog: _workLog, ...m }) => m), tools, numPredict);
  // A cloud model (core/models/cloud-model.ts) takes the same request, sent to Ollama's servers. It uses
  // no graphics memory here, so it doesn't wait in the GPU queue.
  const cloud = isCloudModel(model);
  const ask = (think: boolean) => {
    const body = {
      model,
      // workLog is this app's own marker, not part of Ollama's message format.
      messages: messages.map(({ workLog: _workLog, ...m }) => m),
      stream: think,
      ...thinkSetting(model, think),
      ...(tools.length ? { tools } : {}),
    };
    // Claude speaks a different format; claudeChat translates both ways (core/models/claude.ts).
    if (isClaudeModel(model)) return claudeChat({ model, messages: body.messages, tools, think, stream: think });
    if (cloud) return cloudChat(body);
    // The local Ollama: the one shared sender (core/models/ollama.ts) adds the address, the
    // "stay loaded" setting and a time limit.
    return ollamaChat({ model, messages: body.messages, tools, think, stream: think, numCtx, numPredict, temperature, signal });
  };

  const run = async () => {
    let res = await ask(Boolean(onThinking));
    let failure = res.ok ? '' : await res.text();
    // A model that can't think says so; ask it again the ordinary way.
    if (onThinking && !res.ok && /does not support thinking/i.test(failure)) {
      onThinking = undefined;
      res = await ask(false);
      failure = res.ok ? '' : await res.text();
    }
    if (!res.ok) throw new Error(`${cloud ? 'Cloud' : 'Ollama'} error ${res.status}: ${failure}`);
    if (!onThinking) return (await res.json()) as OllamaReply;
    return readThinkingReply(res, onThinking);
  };
  return cloud ? run() : gpuQueue.add(run, priority, 'ollama', { userId, model });
}

/**
 * Read a reply that arrives a piece at a time (one JSON object per line), putting the pieces
 * together into one whole reply. Thinking pieces come first, then the answer or tool requests.
 */
async function readThinkingReply(res: Response, onThinking: (thinking: string) => void): Promise<OllamaReply> {
  if (!res.body) throw new Error('Ollama sent an empty reply.');
  const message: Required<NonNullable<OllamaReply['message']>> = { content: '', thinking: '', tool_calls: [] };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let doneReason: string | undefined;
  let promptTokens: number | undefined;
  const take = (line: string) => {
    if (!line.trim()) return;
    const piece = JSON.parse(line) as OllamaReply & { error?: string };
    if (piece.error) throw new Error(`Ollama error: ${piece.error}`);
    if (piece.done_reason) doneReason = piece.done_reason;
    if (piece.prompt_eval_count) promptTokens = piece.prompt_eval_count;
    if (piece.message?.thinking) {
      message.thinking += piece.message.thinking;
      onThinking(message.thinking);
    }
    if (piece.message?.content) message.content += piece.message.content;
    if (piece.message?.tool_calls?.length) message.tool_calls.push(...piece.message.tool_calls);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      take(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
  }
  take(buffer);
  return { message, done_reason: doneReason, prompt_eval_count: promptTokens };
}

// How much of the thinking is sent to the chat while it is still growing (the page shows only the
// last few lines), how often, and how much is kept with the finished message.
const LIVE_THOUGHT_CHARS = 600;
const LIVE_THOUGHT_EVERY_MS = 200;
const SAVED_THOUGHT_CHARS = 12_000;

export async function runAgent(options: {
  model: string;
  toolIds: ToolId[];
  /** Tools only this run gets, on top of the bot's own (handing a job to another Flicker). */
  extraTools?: ToolDef[];
  messages: ChatMessage[];
  context: ToolContext;
  /** 'low' for background tasks. Default 'high'. */
  priority?: Priority;
  /** The bot's "Think before answering" switch. Ignored for models that can't think. */
  think?: boolean;
  /** Called whenever a step starts or finishes, so the chat can show it live. */
  onStep: (step: AgentStep) => void;
  /** Picking a run back up after a restart (features/umbra/server/runs.ts): the round to go on from… */
  startRound?: number;
  /** …and the steps it had already finished. */
  initialSteps?: AgentStep[];
  /**
   * Called each time the conversation grows (the model asked for tools; a tool finished), with
   * everything needed to go on from here if the server stops. `round` is the round in progress.
   */
  onCheckpoint?: (checkpoint: { messages: ChatMessage[]; round: number }) => void;
  /** Says when the person pressed Stop (features/umbra/server/runs.ts). Checked before each round and each tool. */
  signal?: AbortSignal;
  /** `model` in the result is the one that answered: for a Flicker set to Auto, the fish Auto chose. */
}): Promise<{ reply: string; steps: AgentStep[]; model: string; continueReason?: string }> {
  // A Flicker set to Auto: Cloud Fish for hard messages and real work (thinking, code)
  // while that's on pace for the month (core/models/cloud-model.ts, autoCloudModel); otherwise the rules
  // in core/models/auto-model.ts choose a local model. One set to Cloud Fish: core/models/cloud-model.ts chooses
  // between the cloud models the same way.
  const lastAsked = options.messages.findLast((m) => m.role === 'user')?.content ?? '';
  const cloudJob = {
    prompt: lastAsked,
    working: Boolean(options.think) || options.toolIds.includes('code') || options.toolIds.includes('host') || options.toolIds.includes('tutor'),
    photos: options.messages.some((m) => Boolean(m.images?.length)),
  };
  const model = options.model === AUTO_MODEL
    ? autoCloudModel(cloudJob) ?? await chooseLocalModel(lastAsked, options.messages.some((m) => Boolean(m.images?.length)))
    : options.model === CLOUD_MODEL
      ? pickCloudModel(cloudJob)
      : options.model;
  const toolIds = options.toolIds;
  const tools = toolsFor(toolIds);
  for (const tool of options.extraTools ?? []) tools.set(tool.schema.function.name, tool);
  // A local model is shown only some tool descriptions up front, plus find_tools to switch on the
  // rest when it needs them (features/umbra/server/tool-finder.ts). Every tool the bot has still runs if called.
  const menu = makeToolMenu(toolIds, { cloud: isCloudModel(model) });
  if (menu.finder) tools.set(FIND_TOOLS, menu.finder);
  for (const tool of options.extraTools ?? []) menu.shown.add(tool.schema.function.name);
  menu.replay(options.messages); // a run picked back up: switch on what it had found before
  // Flickers that do longer jobs (reading, code) keep notes as they go, pinned for the whole run
  // (features/umbra/server/job-notes.ts). A run picked back up starts from the notes it had.
  const jobNotes = makeJobNotes(notesFromSteps(options.initialSteps ?? []));
  if (toolIds.some((id) => READING_TOOLS.includes(id))) {
    tools.set(JOB_NOTE_TOOL, jobNotes.tool);
    menu.shown.add(JOB_NOTE_TOOL);
  }
  let schemas: ToolDef['schema'][] = [];
  let schemaChars = 0;
  // Called at the start of every round, so tools switched on last round are offered from now on.
  const offerTools = (round = 0, ending = false) => {
    const hideLooks = codes && !ending && (readRounds >= MAX_READ_ROUNDS || round >= cap - ACTION_RESERVE);
    schemas = [...tools.values()]
      .filter((t) => menu.shown.has(t.schema.function.name) && !(hideLooks && LOOK_TOOLS.has(t.schema.function.name)))
      .map((t) => t.schema);
    schemaChars = schemaCharsOf(schemas);
  };
  const messages = [...options.messages];
  const steps: AgentStep[] = [...(options.initialSteps ?? [])];
  // The Code tutor reads code too, so it gets the same room and the same cooler, steadier setting.
  const codes = toolIds.includes('code') || toolIds.includes('host') || toolIds.includes('tutor');
  const maxRounds = isClaudeModel(model) ? MAX_ROUNDS_CLAUDE : codes ? MAX_ROUNDS_CODE : MAX_ROUNDS;
  let cap = maxRounds;
  let readRounds = 0;
  let repeatRefunds = 0;
  let actionExt = 0;
  // A Flicker that works on code runs cooler: gemma's default (1.0) invents file paths and
  // misquotes text to replace. Cloud models keep their own setting.
  const temperature = codes && !isCloudModel(model) ? CODE_TEMPERATURE : undefined;
  const thinks = Boolean(options.think) && canThink(model);
  const numCtx = numCtxFor(toolIds, model);
  const cloud = isCloudModel(model);
  const priority = options.priority ?? 'high';
  // The prompt may take this many tokens; the rest is the answer's.
  const promptBudget = numCtx - answerRoom(thinks);

  const checkpoint = (round: number) => {
    try {
      options.onCheckpoint?.({ messages, round });
    } catch (err) {
      console.error('[umbra-agent] checkpoint failed', (err as Error)?.message);
    }
  };

  /**
   * Ask the model, keeping the prompt inside the window: measure everything (tool descriptions
   * too), compact until it fits, keep room for the answer, and if Ollama still says it's too long,
   * learn from its count, compact harder and try again.
   */
  const ask = async (extra: ChatMessage[], withTools: boolean, onThinking?: (thinking: string) => void): Promise<OllamaReply> => {
    // The job notes go last, after the conversation: never folded away, and adding one doesn't
    // change the start of the prompt, which Ollama has already read and keeps.
    extra = [...jobNotes.pinned(), ...extra];
    const fixed = (withTools ? schemaChars : 0) + totalChars(extra);
    for (let attempt = 0; ; attempt++) {
      let numPredict: number | undefined;
      if (!cloud) {
        const cpt = charsPerToken(model);
        // Past this share, older rounds go into the work log even when there'd still be room.
        if (Math.ceil((totalChars(messages) + fixed) / cpt) > numCtx * FOLD_AT_SHARE) foldRounds(messages, KEEP_ROUNDS);
        // After Ollama said no: fold harder than the estimate alone would.
        if (attempt > 0) foldRounds(messages, Math.max(0, KEEP_ROUNDS - attempt));
        const before = totalChars(messages);
        fitPrompt(messages, promptBudget, cpt, fixed, Math.max(0, KEEP_ROUNDS - attempt));
        const used = Math.ceil((totalChars(messages) + fixed) / cpt);
        // Worth knowing when it happens: a model that is shown only part of a tool's answer tends
        // to ask for it again. The tool descriptions are usually what fills a small window.
        if (totalChars(messages) < before) {
          console.warn(
            `[umbra-agent] window tight on ${model}: cut ${before - totalChars(messages)} of ${before} chars of conversation to fit. ` +
              `Window ${numCtx} tokens (${Math.round(numCtx * cpt)} chars at ${cpt.toFixed(2)} chars/token), answer room ${numCtx - promptBudget} tokens, ` +
              `tool descriptions ${withTools ? schemaChars : 0} chars (${schemas.length} tools), pinned notes and extras ${totalChars(extra)} chars.`,
          );
        }
        numPredict = Math.max(256, Math.min(MAX_PREDICT_TOKENS, numCtx - used));
      }
      const sent = [...messages, ...extra];
      const chars = totalChars(sent) + (withTools ? schemaChars : 0);
      try {
        const reply = await askModel(
          model, sent, withTools ? schemas : [], numCtx, priority, options.context.userId, onThinking, numPredict, temperature, options.signal,
        );
        if (!cloud) learnRatio(model, chars, reply.prompt_eval_count);
        return reply;
      } catch (err) {
        const text = (err as Error)?.message ?? '';
        if (cloud || !/exceeds the available context size/i.test(text) || attempt >= MAX_OVERFLOW_RETRIES) throw err;
        const told = Number(/request \((\d+) tokens\)/i.exec(text)?.[1]) || Math.ceil((chars / charsPerToken(model)) * 1.3);
        learnRatio(model, chars, told);
        console.warn(`[umbra-agent] prompt too long for the window (${told} tokens), compacting and retrying`);
      }
    }
  };

  const firstRound = Math.max(0, Math.min(maxRounds, Math.floor(options.startRound ?? 0)));
  let nudges = 0;
  let fakeCalls = 0;
  let cutOffs = 0;
  // A reply the bot gave before being told to go on: kept in case it turns out it was finished.
  let heldAnswer = '';
  // The part of an answer written before it was cut off, to put in front of the rest.
  let partial = '';

  // Loop guards: what each read-only tool call returned (cleared when something changes), the
  // changes that failed, and how many edits to each file failed in a row.
  const seen = new Map<string, { msg: ChatMessage; output: string; summary: string }>();
  // What each look-only tool (ToolDef.readOnly) last answered, and in how many rounds one was
  // asked again and answered the same.
  const looked = new Map<string, string>();
  let sameLookRounds = 0;
  let sameLookStop = false;
  const failedChanges = new Map<string, string>();
  const editFailures = new Map<string, number>();

  for (let round = firstRound; round <= cap; round++) {
    // Stopped by the person: do nothing more.
    options.signal?.throwIfAborted();
    // On the last round, take the tools away so the bot has to answer with what it has.
    let lastRound = round === cap;
    offerTools(round, lastRound);

    // Thinking shows as a step of its own, growing while the model reasons.
    let thought: AgentStep | undefined;
    let thinkingFrom = 0;
    let thinkingUntil = 0;
    let lastShown = 0;
    const showThinking = (thinking: string) => {
      const now = Date.now();
      if (!thought) {
        thought = { id: crypto.randomUUID(), tool: 'thinking', label: 'Thinking', status: 'running' };
        thinkingFrom = now;
      }
      thinkingUntil = now;
      if (now - lastShown < LIVE_THOUGHT_EVERY_MS) return;
      lastShown = now;
      options.onStep({ ...thought, thought: thinking.slice(-LIVE_THOUGHT_CHARS) });
    };

    // A bot that ran out of steps mid-job says where it got to instead of just stopping.
    const extra =
      lastRound && round > 0
        ? [{ role: 'system' as const, content: sameLookStop ? SAME_LOOK_PROMPT : LAST_ROUND_PROMPT }]
        : codes && !lastRound && (readRounds >= MAX_READ_ROUNDS || round >= cap - ACTION_RESERVE)
          ? [{ role: 'system' as const, content: readRounds >= MAX_READ_ROUNDS ? READ_BUDGET_PROMPT : ACTION_RESERVE_PROMPT }]
          : [];
    const askedAt = Date.now();
    const reply = await ask(extra, !lastRound && schemas.length > 0, thinks ? showThinking : undefined);
    // Some models write their thinking into the reply itself, between <think> tags. Move it to
    // where thinking goes, so the reply is only the answer.
    if (reply.message) {
      const split = splitThinking(reply.message.content ?? '');
      reply.message.content = split.content;
      if (split.thinking) reply.message.thinking = [reply.message.thinking, split.thinking].filter(Boolean).join('\n\n');
    }
    let calls = reply.message?.tool_calls ?? [];
    let spoken = reply.message?.content ?? '';
    // Qwen3 / Hermes style written into the text (often on the last round, when no tools were sent,
    // so the server didn't parse it): <tool_call><function=name><parameter=key>value</parameter>
    // </function></tool_call>, or <tool_call>{"name": …, "arguments": …}</tool_call>. Run it for real
    // (on the last round, with one bounded extra round) and never show the markup.
    if (calls.length === 0 && /<tool_call>|<function=/i.test(spoken)) {
      const hermes = parseHermesToolCalls(spoken, (name) => resolveTool(name, tools) !== null);
      if (hermes.calls.length && (!lastRound || actionExt < MAX_ACTION_EXT)) {
        if (lastRound) {
          actionExt++;
          cap = round + 1;
          lastRound = false;
        }
        calls = hermes.calls;
        spoken = hermes.rest;
      } else spoken = stripToolMarkup(spoken);
      if (reply.message) reply.message.content = spoken;
    }
    // Some models write a tool request as JSON, an XML-style tag, or Mistral's name{json} in the
    // reply text instead of Ollama's official tool_calls slot. Turn that into a real tool request.
    if (calls.length === 0 && !lastRound) {
      const isTool = (name: string) => resolveTool(name, tools) !== null;
      const fromText = parseTextToolCalls(spoken, isTool);
      if (fromText.length) {
        calls = fromText;
        spoken = ''; // the text was a tool request, not the answer to show
      } else {
        const inline = parseInlineToolCalls(spoken, isTool);
        if (inline.calls.length) {
          calls = inline.calls;
          spoken = inline.before; // what it said before the request still shows as an update
        }
      }
    }

    // The thinking is over: keep it with the reply, folded away under how long it took.
    const thinking = reply.message?.thinking?.trim() ?? '';
    if (thinking) {
      // Thinking that came inside the reply wasn't shown live: it took about as long as the reply.
      if (!thought) {
        thought = { id: crypto.randomUUID(), tool: 'thinking', label: 'Thinking', status: 'running' };
        thinkingFrom = askedAt;
        thinkingUntil = Date.now();
      }
      const seconds = Math.max(1, Math.round((thinkingUntil - thinkingFrom) / 1000));
      const done: AgentStep = {
        ...thought,
        status: 'done',
        label: `Thought for ${seconds} second${seconds === 1 ? '' : 's'}`,
        seconds,
        thought: thinking.length > SAVED_THOUGHT_CHARS ? `${thinking.slice(0, SAVED_THOUGHT_CHARS)}…` : thinking,
      };
      steps.push(done);
      options.onStep({ ...done });
    }

    const cutOff = reply.done_reason === 'length';
    const canGoOn = calls.length === 0 && !lastRound && schemas.length > 0;

    // It wrote a tool request as text that couldn't be read: tell it to use a real one.
    if (canGoOn && fakeCalls < MAX_FAKE_CALLS && looksLikeToolCall(spoken, [...tools.keys()])) {
      fakeCalls++;
      messages.push({ role: 'assistant', content: spoken }, { role: 'user', content: REAL_TOOL_PROMPT });
      checkpoint(round);
      continue;
    }

    // It said what it would do next but didn't do it (even if it was cut off saying so): show what
    // it said as a step, and tell it to go on.
    if (canGoOn && nudges < MAX_NUDGES && announcesMoreWork(spoken)) {
      nudges++;
      heldAnswer = joinPieces(partial, spoken.trim()).trim();
      partial = '';
      const note: AgentStep = { id: crypto.randomUUID(), tool: 'note', label: 'Update', status: 'done', thought: heldAnswer };
      steps.push(note);
      options.onStep({ ...note });
      messages.push({ role: 'assistant', content: spoken }, { role: 'user', content: NUDGE_PROMPT });
      if (cutOff) foldRounds(messages, KEEP_ROUNDS);
      checkpoint(round);
      continue;
    }

    // Last round, tools already taken away, but the reply was only a plan or a fake tool call:
    // give a bounded extra action turn instead of ending the job there.
    const planOrFake = looksLikeToolCall(spoken, [...tools.keys()]) || announcesMoreWork(spoken);
    if (calls.length === 0 && lastRound && actionExt < MAX_ACTION_EXT && planOrFake) {
      actionExt++;
      cap = round + 2;
      heldAnswer = joinPieces(partial, spoken.trim()).trim();
      partial = '';
      const note: AgentStep = { id: crypto.randomUUID(), tool: 'note', label: 'Update', status: 'done', thought: heldAnswer };
      steps.push(note);
      options.onStep({ ...note });
      messages.push({ role: 'assistant', content: spoken }, { role: 'user', content: ACTION_CONTINUE_PROMPT });
      checkpoint(round);
      continue;
    }

    // Cut off part-way (the window filled up): make room and ask it to go on, tools still in hand.
    if (canGoOn && cutOff && cutOffs < MAX_CONTINUES) {
      cutOffs++;
      if (spoken.trim()) {
        partial = joinPieces(partial, spoken).trim();
        messages.push({ role: 'assistant', content: spoken }, { role: 'user', content: CONTINUE_WITH_TOOLS_PROMPT });
      } else {
        messages.push({ role: 'user', content: OUT_OF_ROOM_PROMPT });
      }
      foldRounds(messages, KEEP_ROUNDS);
      checkpoint(round);
      continue;
    }

    if (calls.length === 0 || lastRound) {
      let answer = stripToolMarkup(joinPieces(partial, reply.message?.content ?? '')).trim();
      // Told to go on, it said it was already done: its earlier reply was the answer after all.
      if (heldAnswer && /^\W*done\W*$/i.test(answer.trim())) {
        steps.splice(steps.findLastIndex((s) => s.tool === 'note'), 1);
        return { reply: stripToolMarkup(heldAnswer), steps, model, continueReason: continueReason(lastRound && !sameLookStop,false, heldAnswer) };
      }
      let stillCut = cutOff;
      // On the last round (no tools left): make room and ask the model to go on from where it
      // stopped, without thinking this time, so all the room goes to the answer.
      for (let tries = 0; stillCut && tries < MAX_CONTINUES; tries++) {
        const more = [
          ...(answer.trim() ? [{ role: 'assistant' as const, content: answer }] : []),
          { role: 'user' as const, content: answer.trim() ? CONTINUE_PROMPT : 'Answer now, briefly, without thinking it through again.' },
        ];
        const next = await ask(more, false);
        const piece = splitThinking(next.message?.content ?? '').content;
        if (!piece.trim()) break;
        answer = answer.trim() ? joinPieces(answer, piece) : piece;
        stillCut = next.done_reason === 'length';
      }
      answer = answer.trim();
      if (stillCut && answer) answer += CUT_OFF_NOTE;
      // Nothing left to say: it often wrote its answer *with* a last small tool call (saving a
      // note, logging learning) and then stopped. That last update was the answer: show it as one.
      if (!answer) {
        const last = steps.findLastIndex((s) => s.tool === 'note');
        const lastThought = last === -1 ? '' : steps[last].thought?.trim() ?? '';
        if (lastThought) {
          steps.splice(last, 1);
          return { reply: stripToolMarkup(lastThought), steps, model, continueReason: continueReason(lastRound && !sameLookStop,stillCut, lastThought) };
        }
      }
      return { reply: answer || (sameLookStop ? sameLookReply(steps, tools) : '…'), steps, model, continueReason: continueReason(lastRound && !sameLookStop,stillCut, answer) };
    }

    // The model wants to use tools. Keep its request in the conversation, then run each one.
    const parsed = calls.map((c) => {
      const args = typeof c.function.arguments === 'string' ? safeJson(c.function.arguments) : c.function.arguments ?? {};
      return resolveTool(c.function.name, tools)?.(args) ?? { name: c.function.name, args };
    });
    // A piece of an answer from before a cut-off, then tools after all: show it as an update.
    const said = joinPieces(partial, spoken).trim();
    partial = '';
    // What it said on the way ("First I'll look at the config"), shown with its steps.
    if (said) {
      const note: AgentStep = { id: crypto.randomUUID(), tool: 'note', label: 'Update', status: 'done', thought: said };
      steps.push(note);
      options.onStep({ ...note });
    }
    messages.push({
      role: 'assistant',
      content: spoken,
      tool_calls: parsed.map((p) => ({ function: { name: p.name, arguments: p.args } })),
      ...(thinking ? { thinking } : {}),
    });
    checkpoint(round);

    // All the results of this round share a quarter of the window.
    const roundChars = Math.floor(numCtx * charsPerToken(model) * ROUND_TOOL_SHARE);
    const perCall = Math.max(SHORT_TOOL_CHARS * 2, Math.floor(roundChars / parsed.length));

    let reusedLooks = 0;
    let sameLooks = 0;
    let haltJob = '';
    const runCall = async (call: (typeof parsed)[number]) => {
      const def = tools.get(call.name);
      const step: AgentStep = {
        id: crypto.randomUUID(),
        tool: call.name,
        label: def ? def.label(call.args) : `Using ${call.name}`,
        status: 'running',
      };
      options.onStep({ ...step });

      const key = `${call.name} ${stableJson(call.args)}`;
      const readOnly = READ_ONLY_TOOLS.has(call.name);
      const looksOnly = Boolean(def?.readOnly);
      const earlier = readOnly ? seen.get(key) : undefined;
      let output: string;
      let failed = false;
      let reused = false;
      let halt: string | undefined;
      const looksBlocked = LOOK_TOOLS.has(call.name) && (readRounds >= MAX_READ_ROUNDS || (codes && !lastRound && round >= cap - ACTION_RESERVE));
      if (looksBlocked) {
        Object.assign(step, { status: 'error', summary: 'Look-around budget used; act now' });
        failed = true;
        output = 'You have used your look-around budget for this message. Use host_edit, host_write, host_run, or host_git now.';
      } else if (earlier) {
        // Same look again, even if the earlier result was folded out of the prompt: short summary, and this does not need a new look.
        reused = true;
        Object.assign(step, { status: 'done', summary: earlier.summary ? `Already read; ${earlier.summary}` : 'Already read; reused a short summary' });
        output =
          `Already read or listed (same tool and arguments); nothing has changed. Short summary:\n${clip(earlier.output, 400)}\n` +
          'Act now: do not call this again. Use host_edit, host_write, host_run, host_git, or host_search for something new.';
      } else if (failedChanges.has(key)) {
        Object.assign(step, { status: 'error', summary: 'Same failed change again' });
        failed = true;
        output =
          `Error: You already tried exactly this and it failed: ${failedChanges.get(key)}\n` +
          'Running it again will fail the same way. Change something first (read the file again and copy the exact text, or try a different approach).';
      } else {
        try {
          if (!def) throw new Error(`There is no tool called ${call.name}.`);
          options.signal?.throwIfAborted(); // stopped: don't start another tool
          const result = await def.run(call.args, {
            ...options.context,
            priority,
            // A long tool (a teammate at work) can show its progress before it finishes.
            progress: (update) => {
              Object.assign(step, update);
              options.onStep({ ...step });
            },
          });
          Object.assign(step, {
            status: 'done',
            summary: result.summary,
            links: result.links,
            image: result.image,
            edit: result.edit,
            approval: result.approval,
            bot: result.bot,
            children: result.children,
            detail: result.detail,
          });
          output = result.output;
          halt = result.halt;
          // A tool that only looks (ToolDef.readOnly, e.g. read_plan), asked again and answering
          // exactly as before: say so, and count it. It was really run, so if the person changed
          // the thing meanwhile the model gets the new answer, never an old one.
          if (looksOnly) {
            if (looked.get(key) === output) {
              sameLooks += 1;
              step.summary = 'Nothing has changed since the last look';
              output = `You already have exactly this: nothing has changed since you last called ${call.name}. Do not call it again. Do the next step, or answer the user now.\n\n${output}`;
            } else looked.set(key, output);
          }
        } catch (err) {
          const message = (err as Error).message || 'The tool failed.';
          Object.assign(step, { status: 'error', summary: message });
          output = `Error: ${message}`;
          failed = true;
        }
        // Bookkeeping tools change nothing in the project, so earlier looks still hold.
        const neutral = NEUTRAL_TOOLS.has(call.name);
        if (!readOnly && !neutral && !looksOnly && !failed) {
          sameLookRounds = 0; // it got something done since: looking again is fair
          // Something may have changed: earlier looks and failures no longer hold.
          seen.clear();
          failedChanges.clear();
        }
        if (!readOnly && !neutral && !looksOnly && failed) failedChanges.set(key, oneLine(output.replace(/^Error:\s*/, ''), 300));
      }

      // Edits that keep failing on one file: show the file as it is now, around the change.
      const edit = EDIT_TOOLS[call.name];
      if (edit) {
        const fileKey = `${call.name} ${String(call.args.workspace ?? '')} ${String(call.args.path ?? '')}`;
        if (!failed) editFailures.delete(fileKey);
        else {
          const count = (editFailures.get(fileKey) ?? 0) + 1;
          editFailures.set(fileKey, count);
          if (count >= MAX_EDIT_FAILURES && tools.has(edit)) {
            output += await currentTextAround(tools.get(edit)!, call.args, options.context, priority);
          }
        }
      }

      const message: ChatMessage = { role: 'tool', tool_name: call.name, content: clip(output, perCall) };
      if (readOnly && !failed && !earlier) seen.set(key, { msg: message, output, summary: step.summary ?? '' });
      return { step, reused, message, halt };
    };

    const readOnlyName = (name: string) => READ_ONLY_TOOLS.has(name);
    let index = 0;
    while (index < parsed.length) {
      const start = index;
      if (readOnlyName(parsed[index].name)) {
        while (index < parsed.length && readOnlyName(parsed[index].name)) index++;
      } else {
        index++;
      }
      const batch = parsed.slice(start, index);
      const ran = batch.length > 1 ? await Promise.all(batch.map(runCall)) : [await runCall(batch[0])];
      for (const item of ran) {
        steps.push(item.step);
        options.onStep({ ...item.step });
        messages.push(item.message);
        if (item.reused) reusedLooks += 1;
        if (item.halt) haltJob = item.halt;
        checkpoint(round);
      }
    }
    // Asking for what it already has, a second round running: the next round is the answer.
    if (sameLooks > 0 && ++sameLookRounds >= MAX_SAME_LOOK_ROUNDS) {
      sameLookStop = true;
      cap = Math.min(cap, round + 1);
    }
    if (haltJob) {
      messages.push({ role: 'user', content: STUCK_PROMPT });
      cap = Math.min(cap, round + 1);
      checkpoint(round);
    }

    const lookCalls = parsed.filter((p) => LOOK_TOOLS.has(p.name));
    const onlyLooks = parsed.length > 0 && parsed.every((p) => LOOK_TOOLS.has(p.name) || NEUTRAL_TOOLS.has(p.name));
    if (onlyLooks && lookCalls.length > 0 && reusedLooks === lookCalls.length) {
      messages.push({ role: 'user', content: REPEAT_READ_PROMPT });
      if (repeatRefunds < MAX_REPEAT_REFUNDS) {
        repeatRefunds++;
        round--;
      }
      checkpoint(round);
      continue;
    }
    if (onlyLooks) readRounds += 1;
  }
  return { reply: '…', steps, model }; // not reached: the last round always returns
}

// ------------------------------------------------------------------ loop guards

/** Tools that only look, so the same call with the same arguments gives the same answer until something changes. */
const READ_ONLY_TOOLS = new Set([
  'list_folder', 'read_file', 'search_code',
  'host_list', 'host_read', 'host_search', 'host_definition', 'host_summarize',
  'web_search', 'read_webpage', 'calculate', 'check_page',
]);
const LOOK_TOOLS = new Set([
  'list_folder', 'read_file', 'search_code',
  'host_list', 'host_read', 'host_search', 'host_definition', 'host_summarize',
  'web_search', 'read_webpage', 'calculate', 'check_page',
]);
/** Tools that only keep the run's own books: they neither change the project nor are worth caching. */
const NEUTRAL_TOOLS = new Set([JOB_NOTE_TOOL, FIND_TOOLS]);
/** Tools that edit a file, and the tool that reads that file back. */
const EDIT_TOOLS: Record<string, string> = { propose_edit: 'read_file', host_edit: 'host_read', host_write: 'host_read' };
/** After this many rounds in which a look-only tool was asked again and answered the same, the model must answer. */
const MAX_SAME_LOOK_ROUNDS = 2;
/** After this many failed edits in a row on one file, the file's current text is shown. */
const MAX_EDIT_FAILURES = 3;
/** Lines shown on each side of where the failed edit was aimed. */
const AROUND_LINES = 30;

/** JSON with its keys in order, so the same arguments always give the same text. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The file as it is now, around the text an edit was trying to replace, for after repeated failures. */
async function currentTextAround(reader: ToolDef, args: Record<string, unknown>, context: ToolContext, priority: Priority): Promise<string> {
  try {
    const readArgs: Record<string, unknown> = { path: args.path };
    if (args.workspace) readArgs.workspace = args.workspace;
    const read = await reader.run(readArgs, { ...context, priority });
    const lines = read.output.split('\n');
    const find = typeof args.find === 'string' ? args.find : '';
    const target = find.split('\n').map((l) => l.trim()).find((l) => l.length >= 4) ?? '';
    let at = target ? lines.findIndex((l) => l.includes(target)) : -1;
    // Not found as written: try its first 30 characters.
    if (at < 0 && target.length > 30) at = lines.findIndex((l) => l.includes(target.slice(0, 30)));
    const from = at < 0 ? 0 : Math.max(0, at - AROUND_LINES);
    const to = at < 0 ? Math.min(lines.length, AROUND_LINES * 3) : Math.min(lines.length, at + AROUND_LINES + 1);
    return (
      `\n\nThis edit has failed ${MAX_EDIT_FAILURES} times in a row. ` +
      `${at < 0 ? 'The text you are looking for was not found; here is the start of the file' : 'Here is the file as it is now, around that spot'} ` +
      `(line numbers are only for reference; copy the text without them):\n${lines.slice(from, to).join('\n')}`
    );
  } catch (err) {
    return `\n\n(Couldn't read the file to show it: ${(err as Error).message})`;
  }
}

/** Tool requests written as text that couldn't be read are answered with this, a few times at most. */
const MAX_FAKE_CALLS = 2;
const REAL_TOOL_PROMPT =
  'That tool request was written as text, so it did not run. Use a real tool call (the tools you were given), not text that looks like one.';
const CONTINUE_WITH_TOOLS_PROMPT =
  'Your reply was cut off because it ran out of room (older steps have been shortened to make room). ' +
  'Carry on from where you stopped, without repeating anything. Use your tools if there is more to do.';
const OUT_OF_ROOM_PROMPT =
  'You ran out of room while thinking (older steps have been shortened to make room). Think less: ' +
  'take the next step with one tool call now, or give your answer.';

/** Text that looks like a tool request the parsers couldn't read. */
function looksLikeToolCall(text: string, toolNames: string[]): boolean {
  if (!text.trim()) return false;
  if (/\[TOOL_CALLS\]|\[ARGS\]|<tool_call>|<\|tool_call|"(?:name|function)"\s*:\s*"[a-z_]+"\s*,\s*"(?:arguments|parameters|args)"/i.test(text)) return true;
  const names = toolNames.map((n) => n.replace(/[^a-z0-9_]/gi, '')).filter(Boolean);
  return names.length > 0 && new RegExp(`\\b(?:${names.join('|')})\\s*[({]`).test(text);
}

/**
 * Split thinking written inside a reply (<think>…</think>, as DeepSeek-R1 and Qwen do when their
 * thinking isn't switched on through Ollama) from the answer. Also handles a reply whose opening
 * <think> tag was left out, and one cut off before its closing tag.
 */
function splitThinking(raw: string): { thinking: string; content: string } {
  // Gemma writes its thinking between <|channel>thought … <channel|>; when that leaks into the
  // reply, it goes where thinking goes, and stray channel/turn tags are dropped.
  const channelled: string[] = [];
  const text = raw
    .replace(/<\|channel\|?>\s*(?:thought|analysis)?([\s\S]*?)<\|?channel\|>/gi, (_, inner: string) => {
      channelled.push(inner.trim());
      return '';
    })
    .replace(/<\|\/?(?:channel|message|start|end|return|call|constrain|turn)\|?>|<\/?(?:channel|message|start|end|return|call|constrain|turn)\|>|<\/?(?:start_of_turn|end_of_turn)>/gi, '');
  if (!/<\/?think>/i.test(text)) return { thinking: channelled.filter(Boolean).join('\n\n'), content: channelled.length ? text.trim() : text };
  const parts: string[] = [...channelled];
  let content = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, inner: string) => {
    parts.push(inner.trim());
    return '';
  });
  // "…thinking…</think>answer": the opening tag was in the prompt template, not the reply.
  const close = content.search(/<\/think>/i);
  if (close >= 0) {
    parts.unshift(content.slice(0, close).trim());
    content = content.slice(close).replace(/^<\/think>/i, '');
  }
  // "<think>thinking…" with no end: it never got to the answer.
  const open = content.search(/<think>/i);
  if (open >= 0) {
    parts.push(content.slice(open + '<think>'.length).trim());
    content = content.slice(0, open);
  }
  return { thinking: parts.filter(Boolean).join('\n\n'), content: content.trim() };
}

/** Put a continued reply back together, keeping the space (or line break) between the two pieces. */
function joinPieces(first: string, second: string): string {
  if (!first) return second;
  if (!second) return first;
  if (/\s$/.test(first) || /^\s/.test(second)) return first + second;
  // The model almost always stops between words (its pieces of text start with the space), so the
  // two parts get a space between them, unless the second goes on with punctuation.
  return /^[.,;:!?)\]}'’"]/.test(second) ? first + second : `${first} ${second}`;
}

/**
 * Models often guess generic tool names (list_folder, read_file, search_code) that this bot
 * doesn't have, e.g. when it works through the host_ tools instead. Map a guess onto the bot's
 * matching tool, renaming arguments where they differ. Returns null if nothing fits.
 */
const TOOL_ALIASES: Record<string, { name: string; args?: Record<string, string> }[]> = {
  list_folder: [{ name: 'host_list' }],
  read_file: [{ name: 'host_read' }],
  host_list: [{ name: 'list_folder' }],
  host_read: [{ name: 'read_file' }],
};

function resolveTool(
  name: string,
  tools: ReadonlyMap<string, unknown>,
): ((args: Record<string, unknown>) => { name: string; args: Record<string, unknown> }) | null {
  if (tools.has(name)) return (args) => ({ name, args });
  const alias = TOOL_ALIASES[name]?.find((a) => tools.has(a.name));
  if (!alias) return null;
  return (args) => {
    const renamed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) renamed[alias.args?.[key] ?? key] = value;
    return { name: alias.name, args: renamed };
  };
}

/**
 * Some models (Devstral, for example) write a tool request as JSON in the reply
 * text instead of Ollama's official tool_calls slot: {"name": "search_code",
 * "arguments": {"text": "page.tsx"}}, or as an XML-style tag:
 * <search_code text="page.tsx"/>. If it names a real tool, treat it as a real
 * request so the tool actually runs.
 */
function parseTextToolCalls(
  content: string,
  isTool: (name: string) => boolean,
): NonNullable<NonNullable<OllamaReply['message']>['tool_calls']> {
  const text = content.trim();
  if (!text) return [];

  const asCall = (value: unknown): { function: { name: string; arguments: Record<string, unknown> } } | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const obj = value as Record<string, unknown>;
    const fn = obj.function && typeof obj.function === 'object' && !Array.isArray(obj.function)
      ? (obj.function as Record<string, unknown>)
      : obj;
    const name = typeof fn.name === 'string' ? fn.name.trim() : '';
    if (!name || !isTool(name)) return null;
    let args: unknown = fn.arguments ?? fn.args ?? fn.parameters ?? {};
    if (typeof args === 'string') args = safeJson(args);
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
    return { function: { name, arguments: args as Record<string, unknown> } };
  };

  const consider = (value: unknown) => {
    if (Array.isArray(value)) {
      const calls = value.map(asCall).filter((c): c is NonNullable<typeof c> => c !== null);
      return calls.length === value.length && calls.length > 0 ? calls : [];
    }
    if (value && typeof value === 'object' && Array.isArray((value as { tool_calls?: unknown }).tool_calls)) {
      return consider((value as { tool_calls: unknown[] }).tool_calls);
    }
    const one = asCall(value);
    return one ? [one] : [];
  };

  const unfenced = text.replace(/^```(?:json|tool|tools)?\s*/i, '').replace(/\s*```$/, '').trim();
  for (const candidate of [text, unfenced]) {
    try {
      const found = consider(JSON.parse(candidate));
      if (found.length) return found;
    } catch {
      // not a single JSON value
    }
  }

  const found: NonNullable<NonNullable<OllamaReply['message']>['tool_calls']> = [];
  for (const snippet of jsonSnippets(unfenced)) {
    try {
      found.push(...consider(JSON.parse(snippet)));
    } catch {
      // keep looking
    }
  }
  if (found.length) return found;

  // Others write it as an XML-style tag: <list_folder path="src"/>. Only tags
  // that name a real tool count, so ordinary HTML in a reply is left alone.
  for (const m of unfenced.matchAll(/<([a-z_][a-z0-9_]*)((?:\s+[a-z_][a-z0-9_]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/gi)) {
    if (!isTool(m[1])) continue;
    const args: Record<string, unknown> = {};
    for (const a of m[2].matchAll(/([a-z_][a-z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      args[a[1]] = a[2] ?? a[3] ?? '';
    }
    found.push({ function: { name: m[1], arguments: args } });
  }
  return found;
}

/** Remove tool-call markup (Qwen3/Hermes XML or JSON in <tool_call> tags) so it never shows in a reply. */
export function stripToolMarkup(text: string): string {
  return text
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, '')
    .replace(/<\/?tool_call>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Qwen3 / Hermes tool requests written as text. Returns the calls naming real tools, and the text
 * with every tool-call block taken out.
 */
export function parseHermesToolCalls(
  content: string,
  isTool: (name: string) => boolean,
): { calls: NonNullable<NonNullable<OllamaReply['message']>['tool_calls']>; rest: string } {
  const calls: NonNullable<NonNullable<OllamaReply['message']>['tool_calls']> = [];
  const value = (raw: string): unknown => {
    const v = raw.replace(/^\n+|\n+$/g, '').trim();
    if (/^(?:[[{]|-?\d+(?:\.\d+)?$|true$|false$|null$)/.test(v)) {
      try {
        return JSON.parse(v);
      } catch {}
    }
    return v;
  };
  // XML: <function=name> <parameter=key> value </parameter> … </function>
  for (const m of content.matchAll(/<function=\s*([A-Za-z_][\w.-]*)\s*>([\s\S]*?)(?:<\/function>|$)/gi)) {
    if (!isTool(m[1])) continue;
    const args: Record<string, unknown> = {};
    for (const p of m[2].matchAll(/<parameter=\s*([A-Za-z_][\w-]*)\s*>([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|$)/gi)) args[p[1]] = value(p[2]);
    calls.push({ function: { name: m[1], arguments: args } });
  }
  // JSON: <tool_call>{"name": "...", "arguments": {...}}</tool_call>
  for (const m of content.matchAll(/<tool_call>\s*(\{[\s\S]*?\})\s*(?:<\/tool_call>|$)/gi)) {
    try {
      const obj = JSON.parse(m[1]) as { name?: unknown; arguments?: unknown; parameters?: unknown };
      const name = typeof obj.name === 'string' ? obj.name : '';
      if (!name || !isTool(name)) continue;
      let args = obj.arguments ?? obj.parameters ?? {};
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch {
          args = {};
        }
      }
      calls.push({ function: { name, arguments: (args && typeof args === 'object' ? args : {}) as Record<string, unknown> } });
    } catch {}
  }
  return { calls, rest: stripToolMarkup(content) };
}

/**
 * Mistral-style tool requests written after some text: `Let me look:list_folder{"path": "src"}` or
 * `[TOOL_CALLS]list_folder[ARGS]{"path": "src"}` (Devstral does this when the special markers come
 * out as text). Only names of real tools count. `before` is what it said ahead of the first one.
 */
function parseInlineToolCalls(
  content: string,
  isTool: (name: string) => boolean,
): { calls: NonNullable<NonNullable<OllamaReply['message']>['tool_calls']>; before: string } {
  const calls: NonNullable<NonNullable<OllamaReply['message']>['tool_calls']> = [];
  let before = '';
  const pattern = /(?:\[TOOL_CALLS\]\s*)?\b([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[ARGS\]\s*)?(?=\{)/g;
  let m: RegExpExecArray | null;
  while ((m = pattern.exec(content))) {
    if (!isTool(m[1])) continue;
    const open = m.index + m[0].length;
    const json = jsonSnippets(content.slice(open))[0];
    if (!json || !content.slice(open).startsWith(json)) continue;
    let args: unknown;
    try {
      args = JSON.parse(json);
    } catch {
      continue;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) continue;
    if (calls.length === 0) before = content.slice(0, m.index).replace(/\[TOOL_CALLS\]/g, '').replace(/[\s:]+$/, '').trim();
    calls.push({ function: { name: m[1], arguments: args as Record<string, unknown> } });
    pattern.lastIndex = open + json.length;
  }
  return { calls, before };
}

/** Top-level JSON objects or arrays sitting inside a larger string. */
function jsonSnippets(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const start = text[i];
    if (start !== '{' && start !== '[') continue;
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (escape) escape = false;
        else if (ch === '\\') escape = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) {
          out.push(text.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
  }
  return out;
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

export type { ChatMessage };
