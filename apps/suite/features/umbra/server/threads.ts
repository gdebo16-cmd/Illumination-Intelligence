// features/umbra/server/threads.ts - a Flicker's threads: separate conversations besides its main chat.
//
// Every Flicker has one main, ongoing chat (messages with no thread). A thread is another
// conversation with the same Flicker: same personality, tools and memory of you, but its own
// messages, its own running summary and its own photos. Threads are what let the primary
// Flicker take over from Lumen chat, which keeps many separate conversations (Project Twilight).
//
// Where a thread shows up in other files: a message's thread_id (features/umbra/server/bots.ts), the chat key
// "umbra:<bot id>:<thread id>" (core/chat/chat-images.ts), and a run's thread (features/umbra/server/runs.ts).
// A Flicker still works on one message at a time, whichever thread it is in.

import 'server-only';
import crypto from 'node:crypto';
import db from '@/core/db/db';
import { chatKey, deletePhotos } from '@/core/chat/chat-images';
import { forgetChat } from '@/core/chat/chat-memory';
import { getBot } from './bots';

export interface Thread {
  id: string;
  botId: string;
  title: string;
  createdAt: string;
  /** When it last got a message (or was made, or renamed). */
  updatedAt: string;
}

export const THREAD_TITLE_MAX = 80;
/** What a thread is called until its first message names it (app/api/umbra/bots/[id]/chat). */
export const NEW_THREAD_TITLE = 'New conversation';
const COLUMNS = 'id, bot_id AS botId, title, createdAt, updatedAt';

/** A title as typed: trimmed, on one line, not too long. '' when there is nothing usable. */
const tidy = (title: unknown): string =>
  (typeof title === 'string' ? title.trim().replace(/\s+/g, ' ').slice(0, THREAD_TITLE_MAX) : '');

/** This Flicker's threads, the one used most recently first. Empty if the Flicker isn't yours. */
export function listThreads(userId: string, botId: string): Thread[] {
  if (!getBot(userId, botId)) return [];
  return db
    .prepare(`SELECT ${COLUMNS} FROM UmbraThread WHERE bot_id = ? AND user_id = ? ORDER BY updatedAt DESC, rowid DESC`)
    .all(botId, userId) as unknown as Thread[];
}

/** One thread, only if it belongs to this Flicker and this profile. */
export function getThread(userId: string, botId: string, threadId: string): Thread | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM UmbraThread WHERE id = ? AND bot_id = ? AND user_id = ?`)
    .get(threadId, botId, userId) as unknown as Thread | undefined;
  return row ?? null;
}

/** Start a new thread with this Flicker. Null if the Flicker isn't yours. */
export function createThread(userId: string, botId: string, title?: unknown): Thread | null {
  if (!getBot(userId, botId)) return null;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO UmbraThread (id, bot_id, user_id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, botId, userId, tidy(title) || NEW_THREAD_TITLE, now, now,
  );
  return getThread(userId, botId, id);
}

/** Give a thread a new title. Null if it isn't yours or the title is empty. */
export function renameThread(userId: string, botId: string, threadId: string, title: unknown): Thread | null {
  const next = tidy(title);
  if (!next || !getThread(userId, botId, threadId)) return null;
  db.prepare('UPDATE UmbraThread SET title = ? WHERE id = ?').run(next, threadId);
  return getThread(userId, botId, threadId);
}

/** Delete a thread with its messages, photos, summary and saved exchanges. The Flicker stays. */
export function deleteThread(userId: string, botId: string, threadId: string): boolean {
  if (!getThread(userId, botId, threadId)) return false;
  const key = chatKey.umbra(botId, threadId);
  db.prepare('DELETE FROM UmbraMessage WHERE bot_id = ? AND thread_id = ?').run(botId, threadId);
  deletePhotos(key);
  forgetChat(key);
  db.prepare('DELETE FROM memory_extractions WHERE conversation_id = ?').run(key);
  db.prepare('DELETE FROM UmbraThread WHERE id = ?').run(threadId);
  return true;
}
