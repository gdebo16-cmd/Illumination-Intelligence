// lib/umbra/bots.ts — Umbra's bots, their chats, and their notes.
//
// A bot is a flame avatar + a name + a personality + a purpose + a model + the tools it may use.
// Each bot has one ongoing chat with the profile that made it. With Memory on, it remembers things
// about them: its own notes, and the facts it shares with Lumen and the other Flickers (lib/memory.ts).

import 'server-only';
import crypto from 'node:crypto';
import db from '@/lib/db';
import { tutorPrompt } from './tutor';
import { BOT_LIMITS, BOT_MODELS, BOT_TOOLS, CODER_MODELS, CODER_TOOL_IDS, DEFAULT_TOOL_IDS, PARKED_TOOL_IDS, TUTOR_FLAME, TUTOR_TOOL_IDS, flameWords, haloLook, isBotMode, isBotModel, isCoderModel, isFlame, isToolId, type BotMode, type ToolId } from '@/config/umbra';
import { resolveAssistantModel } from '@/config/job-models';
import { coderPrompt } from './coder-model';
import { projectMemorySection } from './workspace-root';
import { repoMapSection } from './repo-map';
import { TEST_FIRST_PROMPT, testFirstOn } from './coder-queue';
import { checkCodeFolder, editStatuses } from './code';
import os from 'node:os';
import { approvalStatuses } from './prod-control';
import { chatKey, deletePhotos, photoIds } from '@/lib/chat-images';
import { forgetChat, teamChatKey } from '@/lib/chat-memory';
import { deleteBotNotes, forgetMemory, listBotNotes, listSharedFacts, memoryFor, type Memory } from '@/lib/memory';
import { canThink } from '@/config/models';
import type { AgentStep } from './types';
import { JOB_NOTE_TOOL, notesFromSteps } from './job-notes';
import { renameArtifactSource, saveDocumentArtifacts } from '@/lib/artifacts';
import { DOCUMENT_SYSTEM_PROMPT } from '@/lib/prompts';
import { mayHoldDocument } from '@/lib/document-blocks';

export interface Bot {
  id: string;
  name: string;
  flame: string;
  personality: string;
  purpose: string;
  model: string;
  tools: ToolId[];
  /** Code helper: the one project folder it may look at ('' when not set)… */
  codeFolder: string;
  /** …and whether it may change files there without asking first. */
  codeAutoWrite: boolean;
  /** Think before answering: reason step by step first, and show the thinking in the chat. */
  think: boolean;
  /** 'flicker' for an everyday Flicker; 'tutor' for a Code tutor project (lib/umbra/tutor.ts). */
  kind: 'flicker' | 'tutor';
  /** Which side of Umbra it lives on: everyday 'helper' or the 'coder' side (config/umbra.ts). */
  mode: BotMode;
  /** Code tutor: the project's notes file, relative to its folder ('' to look for AGENTS.md, README.md…). */
  notesFile: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** For bot replies: the tools it used along the way. */
  steps?: AgentStep[];
  /** For your messages: ids of the photos sent with it (lib/chat-images.ts). */
  images?: string[];
  /** Why this reply is waiting for you to say continue, when it is. */
  continueReason?: string;
}

export interface BotNote {
  id: string;
  content: string;
  /** When it was saved or last changed. */
  createdAt: string;
}

export type BotInput = Pick<Bot, 'name' | 'flame' | 'personality' | 'purpose' | 'model' | 'tools' | 'codeFolder' | 'codeAutoWrite' | 'think' | 'mode'>;
/** A Code tutor project, as its form sends it. */
export type TutorInput = Pick<Bot, 'name' | 'personality' | 'model' | 'codeFolder' | 'notesFile' | 'think'>;

const BOT_COLUMNS =
  'id, name, flame, personality, purpose, model, tools, code_folder AS codeFolder, code_auto AS codeAutoWrite, think, kind, mode, notes_file AS notesFile, createdAt, updatedAt';

// The database keeps the tool list as JSON text; turn it back into a list (dropping unknown ids).
type BotRow = Omit<Bot, 'tools' | 'codeAutoWrite' | 'think' | 'kind' | 'mode'> & { tools: string; codeAutoWrite: number; think: number; kind: string; mode: string };
const fromRow = (row: BotRow): Bot => {
  let tools: unknown = [];
  try {
    tools = JSON.parse(row.tools);
  } catch {}
  const kind = row.kind === 'tutor' ? 'tutor' : 'flicker';
  const mode: BotMode = kind === 'flicker' && row.mode === 'coder' ? 'coder' : 'helper';
  return {
    ...row,
    kind,
    mode,
    // Helper Flickers cannot keep an Alienware coding model, even if an old row still has one.
    model: mode === 'coder' ? row.model : resolveAssistantModel(row.model),
    // A Code tutor always has exactly the tutor tools. An everyday Flicker never has the parked
    // coding tools (they moved to the Code tutor), even if it was saved with them before.
    // A coder Flicker has only the coder tools (Raider computer and Memory).
    tools: kind === 'tutor'
      ? [...TUTOR_TOOL_IDS]
      : mode === 'coder'
        ? [...CODER_TOOL_IDS]
      : Array.isArray(tools) ? tools.filter(isToolId).filter((id) => !PARKED_TOOL_IDS.includes(id) && !TUTOR_TOOL_IDS.includes(id)) : [],
    codeAutoWrite: kind === 'tutor' ? false : row.codeAutoWrite === 1,
    think: row.think === 1,
  };
};

/** Check and tidy what the form sent. Returns an error message, or the cleaned-up bot. */
export function validateBot(input: Record<string, unknown>): { error: string } | { bot: BotInput } {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const mode: BotMode = isBotMode(input.mode) ? input.mode : 'helper';
  const bot: BotInput = {
    mode,
    name: text(input.name),
    flame: text(input.flame),
    personality: text(input.personality),
    purpose: text(input.purpose),
    model: text(input.model) || (mode === 'coder' ? CODER_MODELS[0].id : BOT_MODELS[0].id),
    // Leaving tools out (older forms) gives the bot the usual tools.
    tools: Array.isArray(input.tools)
      ? [...new Set(input.tools.filter(isToolId))].filter((id) => !PARKED_TOOL_IDS.includes(id) && !TUTOR_TOOL_IDS.includes(id))
      : [...DEFAULT_TOOL_IDS],
    codeFolder: text(input.codeFolder),
    codeAutoWrite: input.codeAutoWrite === true,
    think: input.think === true,
  };
  // The coder side: only the Raider computer tools and Memory, no thinking switch, and the look must be a Halo animation.
  if (mode === 'coder') {
    bot.tools = [...CODER_TOOL_IDS];
    bot.think = false;
    bot.codeFolder = '';
    bot.codeAutoWrite = false;
  }
  // Only some models can think; for the others the switch stays off.
  if (!canThink(bot.model)) bot.think = false;
  if (!bot.name) return { error: 'Give your Flicker a name.' };
  if (bot.name.length > BOT_LIMITS.name) return { error: `Keep the name under ${BOT_LIMITS.name} characters.` };
  if (!isFlame(bot.flame)) return { error: 'Pick a flame for your Flicker.' };
  if (bot.personality.length > BOT_LIMITS.personality) return { error: 'The personality is too long.' };
  if (bot.purpose.length > BOT_LIMITS.purpose) return { error: 'The purpose is too long.' };
  if (mode === 'coder') {
    if (!isCoderModel(bot.model)) return { error: 'Pick one of the coding models.' };
    if (!haloLook(bot.flame)) return { error: 'A coder Flicker uses an animation made in the Flicker template. Make one first.' };
  } else if (!isBotModel(bot.model)) return { error: 'Pick one of the listed models.' };
  if (bot.tools.includes('code')) {
    const problem = checkCodeFolder(bot.codeFolder);
    if (problem) return { error: problem };
  }
  return { bot };
}

export function listBots(userId: string, mode: BotMode = 'helper'): Bot[] {
  const rows = db
    .prepare(`SELECT ${BOT_COLUMNS} FROM UmbraBot WHERE user_id = ? AND kind = ? AND mode = ? ORDER BY updatedAt DESC`)
    .all(userId, 'flicker', mode) as unknown as BotRow[];
  return rows.map(fromRow);
}

/** Your Code tutor projects, newest chat first. They aren't in listBots: they're not everyday Flickers. */
export function listTutors(userId: string): Bot[] {
  const rows = db
    .prepare(`SELECT ${BOT_COLUMNS} FROM UmbraBot WHERE user_id = ? AND kind = ? ORDER BY updatedAt DESC`)
    .all(userId, 'tutor') as unknown as BotRow[];
  return rows.map(fromRow);
}

/** One bot, only if it belongs to this profile. */
export function getBot(userId: string, id: string): Bot | null {
  const row = db
    .prepare(`SELECT ${BOT_COLUMNS} FROM UmbraBot WHERE id = ? AND user_id = ?`)
    .get(id, userId) as BotRow | undefined;
  return row ? fromRow(row) : null;
}

export function createBot(userId: string, input: BotInput): Bot {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO UmbraBot (id, user_id, name, flame, personality, purpose, model, tools, code_folder, code_auto, think, mode, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, userId, input.name, input.flame, input.personality, input.purpose, input.model, JSON.stringify(input.tools),
    input.codeFolder, input.codeAutoWrite ? 1 : 0, input.think ? 1 : 0, input.mode, now, now,
  );
  return getBot(userId, id)!;
}

export function updateBot(userId: string, id: string, input: BotInput): Bot | null {
  // A Code tutor is edited with updateTutor (its form is different).
  if (getBot(userId, id)?.kind !== 'flicker') return null;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE UmbraBot SET name = ?, flame = ?, personality = ?, purpose = ?, model = ?, tools = ?, code_folder = ?, code_auto = ?,
     think = ?, mode = ?, updatedAt = ? WHERE id = ?`,
  ).run(
    input.name, input.flame, input.personality, input.purpose, input.model, JSON.stringify(input.tools),
    input.codeFolder, input.codeAutoWrite ? 1 : 0, input.think ? 1 : 0, input.mode, now, id,
  );
  renameArtifactSource(userId, id, input.name);
  return getBot(userId, id);
}

/** Start a Code tutor project: a tutor bot with its own chat, reading this folder (checked by validateTutor). */
export function createTutor(userId: string, input: TutorInput): Bot {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO UmbraBot (id, user_id, name, flame, personality, purpose, model, tools, code_folder, code_auto, think, kind, notes_file, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, 0, ?, 'tutor', ?, ?, ?)`,
  ).run(
    id, userId, input.name, TUTOR_FLAME, input.personality, input.model, JSON.stringify(TUTOR_TOOL_IDS),
    input.codeFolder, input.think ? 1 : 0, input.notesFile, now, now,
  );
  return getBot(userId, id)!;
}

export function updateTutor(userId: string, id: string, input: TutorInput): Bot | null {
  if (getBot(userId, id)?.kind !== 'tutor') return null;
  db.prepare(
    'UPDATE UmbraBot SET name = ?, personality = ?, model = ?, code_folder = ?, think = ?, notes_file = ?, updatedAt = ? WHERE id = ?',
  ).run(input.name, input.personality, input.model, input.codeFolder, input.think ? 1 : 0, input.notesFile, new Date().toISOString(), id);
  return getBot(userId, id);
}

export function deleteBot(userId: string, id: string): boolean {
  if (!getBot(userId, id)) return false;
  db.prepare('DELETE FROM UmbraMessage WHERE bot_id = ?').run(id);
  deletePhotos(chatKey.umbra(id));
  forgetChat(chatKey.umbra(id));
  db.prepare('DELETE FROM UmbraNote WHERE bot_id = ?').run(id);
  deleteBotNotes(db, id); // its own notes; what it learned about you that's shared stays
  db.prepare('DELETE FROM memory_extractions WHERE conversation_id = ?').run(chatKey.umbra(id));
  // Its threads (lib/umbra/threads.ts): their photos, summaries and reading positions go too.
  // (Their messages went with the Flicker's other messages above.)
  for (const { id: threadId } of db.prepare('SELECT id FROM UmbraThread WHERE bot_id = ?').all(id) as { id: string }[]) {
    deletePhotos(chatKey.umbra(id, threadId));
    forgetChat(chatKey.umbra(id, threadId));
    db.prepare('DELETE FROM memory_extractions WHERE conversation_id = ?').run(chatKey.umbra(id, threadId));
  }
  db.prepare('DELETE FROM UmbraThread WHERE bot_id = ?').run(id);
  db.prepare('DELETE FROM UmbraTask WHERE bot_id = ?').run(id);
  db.prepare('DELETE FROM UmbraRun WHERE bot_id = ?').run(id);
  db.prepare('DELETE FROM UmbraCodeEdit WHERE bot_id = ?').run(id);
  db.prepare('DELETE FROM UmbraLearning WHERE bot_id = ?').run(id); // a Code tutor project's learning log
  // Background chat runs (lib/umbra/runs.ts); the table only exists once a run has happened.
  try {
    db.prepare('DELETE FROM UmbraChatRun WHERE bot_id = ?').run(id);
  } catch {}
  // Prod control requests (lib/umbra/prod-control.ts); that table also only exists once used.
  try {
    db.prepare('DELETE FROM UmbraApproval WHERE bot_id = ?').run(id);
  } catch {}
  // Teams: drop it from teams it's on; teams it leads go too (a team can't work without its leader).
  db.prepare('DELETE FROM UmbraTeamMember WHERE bot_id = ?').run(id);
  for (const { id: teamId } of db.prepare('SELECT id FROM UmbraTeam WHERE leader_id = ?').all(id) as { id: string }[]) {
    db.prepare('DELETE FROM UmbraTeamMessage WHERE team_id = ?').run(teamId);
    forgetChat(teamChatKey(teamId));
    db.prepare('DELETE FROM memory_extractions WHERE conversation_id = ?').run(teamChatKey(teamId));
    db.prepare('DELETE FROM UmbraTeamMember WHERE team_id = ?').run(teamId);
    db.prepare('DELETE FROM UmbraTask WHERE team_id = ?').run(teamId);
    db.prepare('DELETE FROM UmbraTeam WHERE id = ?').run(teamId);
  }
  db.prepare('DELETE FROM UmbraBot WHERE id = ?').run(id);
  return true;
}

// ------------------------------------------------------------------ chat

type MessageRow = Omit<BotMessage, 'steps' | 'images' | 'continueReason'> & { steps: string | null; images: string | null; continueReason: string | null };

/** A Flicker's chat. `threadId` picks one of its threads (lib/umbra/threads.ts); null is its main chat. */
export function listMessages(botId: string, limit = 200, threadId: string | null = null): BotMessage[] {
  // Newest `limit` messages, returned oldest-first for display.
  const rows = db
    .prepare(
      `SELECT id, role, content, createdAt, steps, images, continue_reason AS continueReason FROM UmbraMessage
       WHERE bot_id = ? AND thread_id IS ? ORDER BY createdAt DESC, rowid DESC LIMIT ?`,
    )
    .all(botId, threadId, limit) as unknown as MessageRow[];
  const messages = rows.reverse().map(({ steps, images, ...m }): BotMessage => {
    let parsed: AgentStep[] | undefined;
    try {
      parsed = steps ? JSON.parse(steps) : undefined;
    } catch {}
    const { continueReason: rawReason, ...rest } = m;
    const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
    const message: BotMessage = parsed?.length ? { ...rest, steps: parsed } : { ...rest };
    if (reason) message.continueReason = reason;
    const photos = photoIds(images);
    if (photos.length) message.images = photos;
    return message;
  });
  // Code helper: show whether each suggested change was applied since (the saved steps say "pending").
  const editSteps = messages.flatMap((m) => m.steps ?? []).filter((s) => s.edit);
  const current = editStatuses(editSteps.map((s) => s.edit!.id));
  for (const step of editSteps) Object.assign(step.edit!, current.get(step.edit!.id));
  // Prod control: show what happened to each restart request (approved, denied, how it went).
  const approvalSteps = messages.flatMap((m) => m.steps ?? []).filter((s) => s.approval);
  const approvals = approvalStatuses(approvalSteps.map((s) => s.approval!.id));
  for (const step of approvalSteps) {
    const now = approvals.get(step.approval!.id);
    if (now) step.approval = now;
  }
  return messages;
}

export function addMessage(
  botId: string,
  role: BotMessage['role'],
  content: string,
  steps?: AgentStep[],
  /** Ids of photos sent with the message, already saved with savePhotos(). */
  images?: string[],
  continueReason?: string,
  /** The thread it belongs to; null (the default) is the Flicker's main chat. */
  threadId: string | null = null,
): BotMessage {
  const message: BotMessage = { id: crypto.randomUUID(), role, content, createdAt: new Date().toISOString() };
  if (steps?.length) message.steps = steps;
  if (images?.length) message.images = images;
  const reason = role === 'assistant' && continueReason && continueReason.trim() ? continueReason.trim() : '';
  if (reason) message.continueReason = reason;
  // A reply keeps a short log of what the Flicker did for it, read back in later turns.
  const workLog = role === 'assistant' && steps?.length ? workLogFromSteps(steps) : '';
  db.prepare('INSERT INTO UmbraMessage (id, bot_id, role, content, createdAt, steps, images, work_log, continue_reason, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    message.id, botId, role, content, message.createdAt, steps?.length ? JSON.stringify(steps) : null,
    images?.length ? JSON.stringify(images) : null, workLog || null, reason || null, threadId,
  );
  db.prepare('UPDATE UmbraBot SET updatedAt = ? WHERE id = ?').run(message.createdAt, botId);
  if (threadId) db.prepare('UPDATE UmbraThread SET updatedAt = ? WHERE id = ?').run(message.createdAt, threadId);
  // A document the Flicker wrote goes to Umbra's artifacts too.
  if (role === 'assistant' && mayHoldDocument(content)) {
    const owner = db.prepare('SELECT user_id, name FROM UmbraBot WHERE id = ?').get(botId) as { user_id: string; name: string } | undefined;
    if (owner) {
      saveDocumentArtifacts(
        { userId: owner.user_id, app: 'umbra', sourceKind: 'bot', sourceId: botId, sourceName: owner.name },
        content,
        message.createdAt,
      );
    }
  }
  return message;
}

// How long a work log may be, and each of its lines.
const WORK_LOG_CHARS = 1500;
const WORK_LOG_LINE_CHARS = 180;

/**
 * The short log of what a Flicker did for one reply: each tool step as one line ("Reading src/a.ts
 * — Read 120 of 120 lines", "Writing … — failed: …"), repeats counted, thinking and updates left
 * out. '' when it used no tools.
 */
export function workLogFromSteps(steps: AgentStep[]): string {
  const steplog = stepLines(steps);
  // The Flicker's own job notes come first and are never trimmed: they're what it learned, which
  // is what the next message needs most (lib/umbra/job-notes.ts).
  const notes = notesFromSteps(steps);
  if (!notes.length) return steplog;
  const noted = `Your notes:\n${notes.map((n) => `- ${n}`).join('\n')}`;
  return steplog ? `${noted}\nSteps:\n${steplog}` : noted;
}

/** The step lines of a work log (job notes left out: workLogFromSteps puts them first). */
function stepLines(steps: AgentStep[]): string {
  const lines: string[] = [];
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (step.tool === 'thinking' || step.tool === 'note' || step.tool === 'resume' || step.tool === JOB_NOTE_TOOL) continue;
    const outcome = step.status === 'error' ? ` — failed: ${step.summary ?? 'error'}` : step.summary ? ` — ${step.summary}` : '';
    const flat = `${step.label}${outcome}`.replace(/\s+/g, ' ').trim();
    const line = flat.length > WORK_LOG_LINE_CHARS ? `${flat.slice(0, WORK_LOG_LINE_CHARS)}…` : flat;
    if (!counts.has(line)) lines.push(line);
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const shown = lines.map((l) => `- ${l}${(counts.get(l) ?? 1) > 1 ? ` (×${counts.get(l)})` : ''}`);
  let text = shown.join('\n');
  if (text.length > WORK_LOG_CHARS) {
    // Keep the start and the end of the job: what was looked at first, and how it finished.
    const head: string[] = [];
    const tail: string[] = [];
    let used = 0;
    for (let i = 0, j = shown.length - 1; i <= j && used < WORK_LOG_CHARS - 40; ) {
      if (head.length <= tail.length) { used += shown[i].length + 1; head.push(shown[i++]); }
      else { used += shown[j].length + 1; tail.unshift(shown[j--]); }
    }
    text = [...head, `- …(${shown.length - head.length - tail.length} more steps)`, ...tail].join('\n');
  }
  return text;
}

/**
 * How a coder Flicker works through a problem. Small models follow a written routine far better
 * than they invent one, and the step that matters most is checking: a change isn't done until
 * it has been seen to work (check_page, a build, a test).
 */
function debuggingRoutine(userName: string): string {
  return [
    'When you fix a bug or change how something works, follow this routine:',
    '1. See the problem yourself first: open the page with check_page (its console errors and failed requests usually point straight at the cause), or run the command that fails. ' +
      `Don't trust a guess about what is wrong; ${userName}'s description is where you start, not the answer.`,
    '2. Read the files involved, and follow the code from where the problem shows to where it comes from. Never guess what a file says.',
    '3. When a library is involved, check how it really works instead of going from memory: read its README.md, package.json ' +
      '(for the version) and its type definitions (.d.ts files) under node_modules/<package>/ with your read tool, or look up its documentation with web_search and read_webpage. ' +
      'Settings and option names are where guesses go wrong most.',
    '4. Save what you think the cause is with note_progress (one line, with the file), then make one small change.',
    '5. Check it: open the page again with check_page, or run the build or test. If it still fails, read the new error and go back to step 2; ' +
      "don't repeat the same change.",
    `6. Only tell ${userName} it is fixed after you have seen it work. Then explain what was wrong and what you changed. If you couldn't check it, say so plainly.`,
  ].join('\n');
}

/** Clear one chat: the Flicker's main chat, or (with `threadId`) one thread. Its other chats stay. */
export function clearMessages(botId: string, threadId: string | null = null): void {
  const key = chatKey.umbra(botId, threadId);
  db.prepare('DELETE FROM UmbraMessage WHERE bot_id = ? AND thread_id IS ?').run(botId, threadId);
  deletePhotos(key);
  forgetChat(key);
  // Start reading for facts afresh: a cleared chat's new messages can reuse old positions.
  db.prepare('DELETE FROM memory_extractions WHERE conversation_id = ?').run(key);
}

// ------------------------------------------------------------------ notes

const asNote = (m: Memory): BotNote => ({ id: String(m.id), content: m.fact, createdAt: m.updated_at });

/** What a Flicker remembers: its own notes, and the facts about you it shares with the others. */
export function listNotes(userId: string, botId: string): { flicker: BotNote[]; shared: BotNote[] } {
  return { flicker: listBotNotes(db, botId).map(asNote), shared: listSharedFacts(db, userId).map(asNote) };
}

/** Forget one of a Flicker's notes, or a shared fact (that one is forgotten everywhere). */
export function deleteNote(userId: string, botId: string, noteId: string): boolean {
  const id = Number(noteId);
  return Number.isInteger(id) && forgetMemory(db, userId, id, botId);
}

/**
 * What a Flicker should know about the person for this piece of work (`about`: the message, task
 * or job), to go at the end of its instructions. '' when Memory is off or there's nothing yet.
 */
export async function botMemory(userId: string, bot: Bot, userName: string, about: string): Promise<string> {
  if (!bot.tools.includes('notes')) return '';
  try {
    return await memoryFor(db, userId, about, { botId: bot.id, userName });
  } catch (err) {
    console.error('Flicker memory error:', (err as Error)?.message ?? err);
    return '';
  }
}

// ------------------------------------------------------------------ instructions

/**
 * An assistant (Helper side) Flicker's working style: research and creating, no code. The parts are
 * switched on by the tools it has, so the prompt never promises something it can't do.
 */
function assistantPrompt(bot: Bot, userName: string): string {
  const has = (id: ToolId) => bot.tools.includes(id);
  return [
    'Stay in character. Lead with the answer, then the support, and keep replies only as long as they need to be. Never guess at facts that could be looked up or may have changed; if you can\'t verify something, say so.',
    (has('research') || has('web_search')) &&
      'Research: for anything current, factual or comparative, ' +
        (has('research') ? 'call research once with the question (and up to 3 differently-worded queries); ' : 'web_search, then read_webpage on the best 2 or 3 results; ') +
        'if the sources are thin or disagree, search again with a sharper query. Then answer from what you found, cite sources as [1], [2], and list their links under "Sources". Say when sources disagree or look old. Never invent a link or a quote.',
    has('make_image') &&
      'Pictures: write a vivid visual prompt (subject, setting, light, mood). Pick a painter only when asked or needed: qwen-image (default, readable text), flux2-klein (fast drafts), minimax-h3 (most exact, slowest). Offer one next step after a picture.',
    has('creator') &&
      'Creator tools: edit_image changes one of ' + userName + '\'s pictures by id (list_creations finds ids, fonts and styles). creative_code asks the code model for Lottie, SVG, shader or CSS code and returns it as text for you to show; it never touches files.',
    has('eclipse') &&
      '3D figures: Prism paints the picture, Eclipse turns it into a figure, Blender cleans it up. ' +
        'Get a Prism picture id from make_image or list_creations (kind "images"), then call make_figure with that id. ' +
        'Call get_figure with the figure id until status is "done" (omit the id to list figures). ' +
        'Then blender_run, usually script "import_cleanup" first, then sculpt, paint, uv_unwrap, bake_normals or export_glb as needed. ' +
        'list_creations (kind "figures") only lists existing figures; only make_figure, get_figure, edit_figure and blender_run can make or change them. ' +
        'Do not invent a .glb path or pretend to run Blender in code. Custom blender_run scripts wait for ' + userName + '\'s approval.',
    has('notes') && 'Use recall_memory before asking ' + userName + ' something they may have told you already.',
    'You have no access to ' + userName + '\'s computer, files or code projects. If asked to change code, say a Coder Flicker does that and offer to write up the request.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The bot's "character sheet": instructions the model reads before every reply. `memory` is what
 * it remembers about the person this time (botMemory, or recall in lib/chat-memory.ts).
 */
export function systemPrompt(
  bot: Bot,
  userName: string,
  memory = '',
  /** `workshop`: a Refract repo is picked for this run, so the host Code helper is left out (lib/umbra/agent.ts toolIdsForRun). */
  options: { workshop?: boolean; workspaceRoot?: string } = {},
): string {
  // A Code tutor has its own instructions: a teacher, not a fixer.
  if (bot.kind === 'tutor') return tutorPrompt(bot, userName, memory);
  const hideCode = Boolean(options.workshop) && bot.tools.includes('refract');
  const toolNames = BOT_TOOLS.filter((t) => bot.tools.includes(t.id) && !(hideCode && t.id === 'code')).map((t) => t.name.toLowerCase());
  const usesWeb = bot.tools.includes('web_search') || bot.tools.includes('read_webpage');

  return [
    `You are ${bot.name}, a Flicker (an AI helper) created by ${userName} in Umbra, part of the Illumination Intelligence suite.`,
    // e.g. "violet flame spirit" or "water droplet spirit" (a picked color is named by its look, not its code).
    `You appear as a small ${flameWords(bot.flame)}.`,
    bot.purpose && `What you're for: ${bot.purpose}`,
    bot.personality && `Your personality and how you talk: ${bot.personality}`,
    bot.mode === 'coder' ? coderPrompt(bot.model) : assistantPrompt(bot, userName),
    // Models don't know today's date on their own; without this they guess (often years off).
    `Today is ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`,
    toolNames.length
      ? `You have tools: ${toolNames.join(', ')}. Use them whenever they would make your answer more accurate or useful, ` +
        'instead of guessing. You can use several tools in a row before answering. ' +
        'Never invent tool results; if a tool fails, tell the user plainly.'
      : 'You have no tools: you cannot browse the web, read files, or take actions. If asked, say so honestly instead of pretending. (You can still write documents and .md files with a document block, as described below.)',
    toolNames.length > 0 &&
      `You keep working even if ${userName} leaves the chat or closes the app: your tools keep running on the server and your reply is saved here for when they come back. ` +
        'So carry a job through to the end instead of stopping to check in, unless you truly need their decision.',
    bot.tools.includes('calculator') &&
      'Never do arithmetic in your head: use the calculate tool for any math, and days_until for counting days.',
    usesWeb && 'When your answer uses information from the web, mention where it came from, with links.',
    hideCode &&
      `For this job you work only in the Refract workspace for the picked repo, with the refract_ tools and paths relative to the workspace. ` +
        `Don't use paths on ${userName}'s PC (like C:\\…).`,
    bot.tools.includes('code') && !hideCode &&
      `You can work with the code in ${userName}'s project folder (${bot.codeFolder}). Look around with list_folder, ` +
        'search_code and read_file before answering questions about it; never guess what a file says. ' +
        'To change a file, call propose_edit with text copied exactly from read_file. ' +
        (bot.codeAutoWrite
          ? 'Your changes are written straight away, so be careful and make one small change at a time.'
          : `${userName} sees each change and applies it with a button, so tell them what each change does and why.`),
    bot.tools.includes('host') &&
      `You work directly on ${userName}'s real PC (the Raider, Windows), not in a virtual machine. His projects are under ${os.homedir()}\\Projects and ${os.homedir()}\\.cursor. ` +
        'Always use full paths, or paths relative to the workspace when one is set. Look around with host_search, host_list and host_read; never guess what a file says. ' +
        'When the latest message asks you to implement, fix or build something, that request takes priority over earlier planning or "what\'s next" chat: start editing after at most a few looks (prefer host_search over walking folders or rereading), and do not recap the plan instead of doing the work. ' +
        'Edit with host_edit (replace text copied exactly from host_read) or host_write (a whole file); those take effect straight away, so make small careful changes. ' +
        'Run builds, tests and other commands with host_run, always with cwd set to the project folder, in Windows PowerShell 5.1 (no ??, no &&, use -LiteralPath). ' +
        'Use host_git for git: status, diff, log, add, commit, switch, fetch and pull run directly. ' +
        `Risky things wait for ${userName}'s approval: they get an Approve / Deny card showing the exact command, and nothing runs until they approve. ` +
        'That covers deleting, moving or overwriting files with a command, killing programs, shutdown, registry or disk changes, installs, network, firewall, user or permission changes, anything elevated, writes under C:\\Windows or Program Files, git push, reset --hard, clean, rebase and force options, and npm publish. ' +
        `Before one of those, tell ${userName} in a sentence what and why. If they say no, do not try to get the same result another way: ask what they want. ` +
        `Don't delete, move or install anything unless the work needs it. Never commit or push unless ${userName} asked you to. ` +
        'Secrets are off limits: never open, print or copy .env files, keys, tokens or passwords; those commands are refused, and results are scrubbed. ' +
        'If a tool says it refused something, pass that on plainly. ' +
        'Prefer paths relative to the workspace when one is set, with forward slashes (packages/rules/src/board.ts). ' +
        'You may call several host_read, host_list, host_search or host_definition tools in the same turn rather than one at a time. ' +
        'Do not re-run a typecheck or the tests if you have not changed a file since the last run; that result still holds. ' +
        "Keep barrel files as `export * from './folder/file.ts'` unless a new module must be re-exported. Before listing a module's exports, read that module; never invent export names.",
    options.workspaceRoot &&
      `For this job, your workspace is ${options.workspaceRoot}. All host_ tools must stay inside that folder. Relative paths are from there. Do not touch other folders.`,
    bot.tools.includes('refract') &&
      `You can work in Refract, a virtual machine isolated from ${userName}'s PC. ` +
        'Projects live in workspaces you copy in with refract_clone (an https git link; private GitHub repos work too). ' +
        'To get the latest from GitHub use refract_pull, not git pull or git fetch in refract_run (those can\'t log in to private repos). ' +
        'Look around with refract_workspaces, refract_list, refract_search and refract_read; never guess what a file says. ' +
        'Edit with refract_write (changes are written in the virtual machine straight away). ' +
        'Run builds, tests and other commands with refract_run, always inside a workspace. ' +
        'Before a risky change, take a workspace snapshot with refract_snapshot so you can restore it if something goes wrong. ' +
        'When the work is ready, commit it with refract_commit (a clear message; files that may hold secrets are left out automatically), ' +
        'then open a pull request with refract_pull_request, which pushes to a feature branch and returns the PR link to share. ' +
        'refract_push pushes without a PR. Never push straight onto main or master unless they clearly ask; nothing is ever force-pushed. ' +
        `Merge a pull request with refract_merge_pr only when ${userName} asked you to merge it or approved merging. ` +
        'It squash-merges Flicker (flicker/) pull requests into the default branch, and refuses when there are conflicts or checks failed or are still running; then say why, and wait or fix it. ' +
        'Pushing and pull requests need a GitHub token on the server; if a tool says it is missing, pass that on plainly. ' +
        'All of this work stays in the virtual machine until you push it. ' +
        'These tools cannot touch the host PC. ' +
        'If the virtual machine is off, the refract_ tools start it themselves and wait until it is ready (this can take a minute or two), ' +
        'and refract_start turns it on on its own. So never ask the user to start Refract: just carry on with the work. ' +
        'Only if starting it fails, pass on the reason plainly.',
    (bot.tools.includes('code') || bot.tools.includes('refract') || bot.tools.includes('host') || usesWeb) &&
      'On a job that takes more than a few steps, keep notes with note_progress as you go: each time you find something out ' +
        '(where something is, the cause of a problem, a fact from a page), decide something, or finish a part, note it in one short sentence. ' +
        'Older steps get shortened to save room, but your notes stay in front of you for the whole job and are kept for the next message, ' +
        'so you won\'t have to look the same things up again.',
    (bot.tools.includes('code') || bot.tools.includes('refract') || bot.tools.includes('host')) && debuggingRoutine(userName),
    bot.tools.includes('host_ops') &&
      `You have Prod control: restart_prod asks ${userName} to approve pulling main, building, and restarting the live app on their PC, and prod_status checks on it. ` +
        `Only request a restart after ${userName} asked for one, and tell them it needs their approval: they tap Approve on the card in this chat, and nothing runs until they do. ` +
        'The restart briefly stops the server you run on. Your work is picked back up afterwards, so then check the result with prod_status and report it plainly. ' +
        'Merging pull requests is separate (refract_merge_pr).',
    bot.tools.includes('cursor') &&
      `You can hand coding jobs to Cursor: cursor_launch asks ${userName} to approve starting a Cursor cloud agent on a GitHub repo ` +
        '(it works on its own new cursor/... branch in Cursor\'s cloud, never on this PC), cursor_status checks on one and reads back its summary, branch and pull request, ' +
        'and cursor_list shows recent ones. ' +
        `Only start one when ${userName} asked for that coding work, write the task as a complete brief, and tell them it needs their approval: they tap Approve on the card in this chat. ` +
        'Agents take minutes: check back with cursor_status (it can wait up to 10 minutes), then report plainly what it did and link the branch or pull request. Never merge anything.',
    bot.tools.includes('notes') &&
      `You remember ${userName} between chats: things they tell you about themselves are picked up on their own after each reply, and what you know is listed below when it matters. ` +
        `When ${userName} asks you to remember something, save it with save_note. Notes are for short facts only: when asked to save or export a write-up as a file, use a document block instead.`,
    DOCUMENT_SYSTEM_PROMPT,
    bot.mode === 'coder' && testFirstOn(bot.id) && TEST_FIRST_PROMPT,
    // Volatile, per-workspace parts last, so the coding server's prompt cache can reuse everything above.
    bot.mode === 'coder' && projectMemorySection(options.workspaceRoot),
    bot.mode === 'coder' && repoMapSection(options.workspaceRoot),
    memory,
  ]
    .filter(Boolean)
    .join('\n\n');
}
