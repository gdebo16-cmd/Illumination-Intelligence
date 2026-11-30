// features/aether/server/drawings.ts - Aether's saved drawings.
//
// One row per drawing: its name and the drawing itself as text (JSON; the shape is in
// features/aether/config.ts). Every drawing passes cleanDrawing() on its way in AND on its way
// out, so what is stored, and what is handed to anyone, is always well formed. Each drawing
// belongs to one profile. Aether reports these to the asset index through features/aether/plugin.ts.

import 'server-only';
import crypto from 'node:crypto';
import db from '@/core/db/db';
import { cleanDrawing, emptyDrawing, LIMITS, type DrawingData } from '../config';

export interface AetherDrawing {
  id: string;
  name: string;
  createdAt: string;
  /** When it was last changed. */
  updatedAt: string;
}

export interface AetherDrawingFull extends AetherDrawing {
  data: DrawingData;
}

// A drawing at every limit is well under this. It stops a runaway save filling the database.
const MAX_BYTES = 500_000;

// The table is made the first time it is needed, not when this file loads (`next build` loads every
// route in many workers at once; the same reason as features/eos/server/plans.ts).
const g = globalThis as unknown as { aetherDrawingsReady?: boolean };
function ready(): void {
  if (g.aetherDrawingsReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS AetherDrawing (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      data TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_aether_drawing_user ON AetherDrawing (user_id, updatedAt);
  `);
  g.aetherDrawingsReady = true;
}

const COLUMNS = 'id, name, createdAt, updatedAt';
const title = (name: unknown) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, LIMITS.name) : '');

/** Start a new, empty drawing. */
export function createDrawing(userId: string, name?: unknown): AetherDrawingFull {
  ready();
  const data = emptyDrawing();
  const now = new Date().toISOString();
  const drawing: AetherDrawingFull = { id: crypto.randomUUID(), name: title(name) || 'Untitled drawing', createdAt: now, updatedAt: now, data };
  db.prepare('INSERT INTO AetherDrawing (id, user_id, name, data, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(drawing.id, userId, drawing.name, JSON.stringify(data), now, now);
  return drawing;
}

/** A profile's drawings, the one changed last first. */
export function listDrawings(userId: string, limit = 100): AetherDrawing[] {
  ready();
  return db.prepare(`SELECT ${COLUMNS} FROM AetherDrawing WHERE user_id = ? ORDER BY updatedAt DESC LIMIT ?`).all(userId, limit) as unknown as AetherDrawing[];
}

/** One drawing with everything in it, only if it belongs to this profile. */
export function getDrawing(userId: string, id: string): AetherDrawingFull | null {
  ready();
  const row = db.prepare(`SELECT ${COLUMNS}, data FROM AetherDrawing WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as (AetherDrawing & { data: string }) | undefined;
  if (!row) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.data);
  } catch {
    // Unreadable text is treated as an empty drawing, not as an error the person can do nothing about.
  }
  return { ...row, data: cleanDrawing(parsed) };
}

/** Store a changed drawing: its name, what is in it, or both. Null when there is no such drawing. */
export function saveDrawing(userId: string, id: string, change: { name?: unknown; data?: unknown }): AetherDrawing | null {
  ready();
  const current = getDrawing(userId, id);
  if (!current) return null;
  const name = change.name === undefined ? current.name : title(change.name) || current.name;
  const data = JSON.stringify(change.data === undefined ? current.data : cleanDrawing(change.data));
  if (data.length > MAX_BYTES) throw new Error('That drawing is too big to save.');
  const updatedAt = new Date().toISOString();
  db.prepare('UPDATE AetherDrawing SET name = ?, data = ?, updatedAt = ? WHERE id = ? AND user_id = ?').run(name, data, updatedAt, id, userId);
  return { id, name, createdAt: current.createdAt, updatedAt };
}

/** Give a drawing a new name. False when there is no such drawing. */
export function renameDrawing(userId: string, id: string, name: string): boolean {
  ready();
  const next = title(name);
  return next ? db.prepare('UPDATE AetherDrawing SET name = ? WHERE id = ? AND user_id = ?').run(next, id, userId).changes > 0 : false;
}

export function deleteDrawing(userId: string, id: string): boolean {
  ready();
  return db.prepare('DELETE FROM AetherDrawing WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
