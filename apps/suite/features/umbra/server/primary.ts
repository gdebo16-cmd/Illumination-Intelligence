// features/umbra/server/primary.ts - each profile's PRIMARY Flicker.
//
// A profile picks one of its everyday Flickers as the primary. It is the one that will follow the
// person around the suite (Project Twilight): its chat takes over from Lumen chat, and later it is
// the Flicker that sees the canvas. It can hand work to other Flickers; they do not follow.
//
// This file only remembers the choice (table UmbraPrimary, one row per profile). Nothing else
// reads it yet. A Coder Flicker or a Code tutor can't be primary. If the chosen Flicker is deleted
// or moved to the Coder side, the profile simply has no primary until another is picked.

import 'server-only';
import db from '@/core/db/db';
import { chatKey } from '@/core/chat/chat-images';
import { getBot, type Bot } from './bots';
import { importLumenChats, moveLumenArtifacts, type LumenImportResult, type SqlDb } from './lumen-import';

const g = globalThis as unknown as { umbraPrimaryReady?: boolean };

function ready(): void {
  if (g.umbraPrimaryReady) return;
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraPrimary (
    user_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    chosenAt TEXT NOT NULL
  )`);
  g.umbraPrimaryReady = true;
}

/** Can this Flicker be a primary? Only an everyday (helper) Flicker. */
const canBePrimary = (bot: Bot | null): bot is Bot => bot !== null && bot.kind === 'flicker' && bot.mode === 'helper';

/** The profile's primary Flicker, or null when none is picked (or the one picked is gone). */
export function getPrimaryFlicker(userId: string): Bot | null {
  ready();
  const row = db.prepare('SELECT bot_id FROM UmbraPrimary WHERE user_id = ?').get(userId) as { bot_id: string } | undefined;
  if (!row) return null;
  const bot = getBot(userId, row.bot_id);
  if (canBePrimary(bot)) return bot;
  // The Flicker was deleted or changed sides: forget the choice.
  db.prepare('DELETE FROM UmbraPrimary WHERE user_id = ?').run(userId);
  return null;
}

/** Make one of the profile's everyday Flickers its primary. Returns it, or an error message. */
export function setPrimaryFlicker(userId: string, botId: string): Bot | { error: string } {
  ready();
  const bot = getBot(userId, botId);
  if (!bot) return { error: 'Flicker not found.' };
  if (!canBePrimary(bot)) return { error: 'Only an everyday Flicker can be your primary.' };
  db.prepare(
    `INSERT INTO UmbraPrimary (user_id, bot_id, chosenAt) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET bot_id = excluded.bot_id, chosenAt = excluded.chosenAt`,
  ).run(userId, bot.id, new Date().toISOString());
  return bot;
}

/**
 * Copy the profile's Lumen conversations into threads of its primary Flicker (features/umbra/server/lumen-import.ts).
 * Safe to run again: each conversation is copied once. The Lumen conversations themselves are left alone.
 * Their artifacts move to the Flicker's list. This runs whenever a primary is picked (the old Lumen
 * chat page is gone, so this is how a profile's older chats reach it).
 */
export function importLumenToPrimary(userId: string): LumenImportResult | { error: string } {
  const bot = getPrimaryFlicker(userId);
  if (!bot) return { error: 'Pick a primary Flicker first.' };
  const sql = db as unknown as SqlDb;
  const result = importLumenChats(sql, { lumen: chatKey.lumen, thread: (botId, threadId) => chatKey.umbra(botId, threadId) }, userId, bot.id);
  result.artifacts = moveLumenArtifacts(sql, userId, bot.id, bot.name);
  return result;
}

/** Go back to having no primary Flicker. */
export function clearPrimaryFlicker(userId: string): void {
  ready();
  db.prepare('DELETE FROM UmbraPrimary WHERE user_id = ?').run(userId);
}
