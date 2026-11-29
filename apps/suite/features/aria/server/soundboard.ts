// features/aria/server/soundboard.ts - the soundboard: a screen full of buttons, each playing one of your sounds.
//
// A button is a row in AriaBoardButton: which sound it plays, what it says, its colour, whether the
// sound goes round and round (for ambience and music), how loud, and its place on the board. The
// sound itself stays where it is (AriaSound); deleting a sound in Aria takes its buttons with it
// (deleteSound in sounds.ts does that itself, because this file already imports that one).

import 'server-only';
import crypto from 'node:crypto';
import db from '@/core/db/db';
import { BOARD_COLORS, BOARD_LABEL_LIMIT, BOARD_LIMIT } from '@/features/aria/config';
import { getSound } from './sounds';

export interface BoardButton {
  id: string;
  soundId: string;
  label: string;
  color: string;
  /** Play it round and round until pressed again. */
  loop: boolean;
  /** 0 to 1. */
  volume: number;
  /** Where the browser loads the sound from. */
  url: string;
  seconds: number;
}

// Made the first time it is needed, not when this file loads (the same reason as sounds.ts).
const g = globalThis as unknown as { ariaBoardReady?: boolean };
function ready(): void {
  if (g.ariaBoardReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS AriaBoardButton (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      sound_id TEXT NOT NULL,
      label TEXT NOT NULL,
      color TEXT NOT NULL,
      loop INTEGER NOT NULL DEFAULT 0,
      volume REAL NOT NULL DEFAULT 1,
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_aria_board_user ON AriaBoardButton (user_id, position);
  `);
  g.ariaBoardReady = true;
}

const cleanLabel = (value: unknown, fallback: string) => ((typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '') || fallback).slice(0, BOARD_LABEL_LIMIT);
const cleanColor = (value: unknown, fallback: string) => (BOARD_COLORS as readonly string[]).find((c) => c === value) ?? fallback;
const cleanVolume = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback);

/** A profile's board, in order. Buttons whose sound is gone, or not finished, are left out. */
export function listBoard(userId: string): BoardButton[] {
  ready();
  const rows = db
    .prepare(
      `SELECT b.id, b.sound_id AS soundId, b.label, b.color, b.loop, b.volume, s.seconds
       FROM AriaBoardButton b JOIN AriaSound s ON s.id = b.sound_id AND s.user_id = b.user_id
       WHERE b.user_id = ? AND s.status = 'done' ORDER BY b.position, b.rowid`,
    )
    .all(userId) as unknown as (Omit<BoardButton, 'loop' | 'url'> & { loop: number })[];
  return rows.map((row) => ({ ...row, loop: Boolean(row.loop), url: `/api/aria/sounds/${row.soundId}` }));
}

/** Put a sound on the board, at the end. Ambience and music start out going round and round. */
export function addButton(userId: string, soundId: unknown, options: { label?: unknown; color?: unknown } = {}): BoardButton[] {
  ready();
  const sound = typeof soundId === 'string' ? getSound(userId, soundId) : null;
  if (!sound || sound.status !== 'done') throw new Error('That sound isn’t finished yet, or it was deleted.');
  const { count, last } = db.prepare('SELECT COUNT(*) AS count, MAX(position) AS last FROM AriaBoardButton WHERE user_id = ?').get(userId) as { count: number; last: number | null };
  if (count >= BOARD_LIMIT) throw new Error(`The board is full (${BOARD_LIMIT} buttons). Take one off first.`);
  const color = cleanColor(options.color, BOARD_COLORS[count % BOARD_COLORS.length]);
  const loop = sound.kind === 'ambience' || sound.kind === 'music' ? 1 : 0;
  db.prepare('INSERT INTO AriaBoardButton (id, user_id, sound_id, label, color, loop, volume, position) VALUES (?, ?, ?, ?, ?, ?, 1, ?)').run(
    crypto.randomUUID(), userId, sound.id, cleanLabel(options.label, sound.prompt), color, loop, (last ?? -1) + 1,
  );
  return listBoard(userId);
}

/** Change a button: what it says, its colour, whether it loops, how loud. Only what is given changes. */
export function changeButton(userId: string, id: string, changes: { label?: unknown; color?: unknown; loop?: unknown; volume?: unknown }): BoardButton[] {
  ready();
  const row = db.prepare('SELECT label, color, loop, volume FROM AriaBoardButton WHERE id = ? AND user_id = ?').get(id, userId) as { label: string; color: string; loop: number; volume: number } | undefined;
  if (!row) throw new Error('That button wasn’t found.');
  db.prepare('UPDATE AriaBoardButton SET label = ?, color = ?, loop = ?, volume = ? WHERE id = ? AND user_id = ?').run(
    changes.label === undefined ? row.label : cleanLabel(changes.label, row.label),
    cleanColor(changes.color, row.color),
    typeof changes.loop === 'boolean' ? (changes.loop ? 1 : 0) : row.loop,
    cleanVolume(changes.volume, row.volume),
    id, userId,
  );
  return listBoard(userId);
}

/** Put the buttons in a new order: the ids, first to last. Ids left out keep their place after those. */
export function orderBoard(userId: string, ids: unknown): BoardButton[] {
  ready();
  if (!Array.isArray(ids)) throw new Error('The new order couldn’t be read.');
  const place = db.prepare('UPDATE AriaBoardButton SET position = ? WHERE id = ? AND user_id = ?');
  const rest = db.prepare('UPDATE AriaBoardButton SET position = position + ? WHERE user_id = ?');
  // Everything is pushed past the end first, so the named ones land in front in the order given.
  rest.run(ids.length + BOARD_LIMIT, userId);
  ids.forEach((id, i) => { if (typeof id === 'string') place.run(i, id, userId); });
  return listBoard(userId);
}

export function removeButton(userId: string, id: string): BoardButton[] {
  ready();
  db.prepare('DELETE FROM AriaBoardButton WHERE id = ? AND user_id = ?').run(id, userId);
  return listBoard(userId);
}
