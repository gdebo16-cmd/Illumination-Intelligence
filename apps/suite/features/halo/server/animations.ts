// features/halo/server/animations.ts - Halo's saved animations.
//
// Until Project Twilight step B2, Halo kept nothing: you made an animation and downloaded it, or it
// was gone. Now "Save" keeps it here, so it is an asset like a picture or a figure (it shows in the
// Library, and Halo reports it to the asset index through features/halo/plugin.ts).
//
// One row per saved animation: the finished Lottie file (what plays), and the settings it was made
// with (its recipe: the shape or template, colours, moves), so it can be reopened later.
// Each belongs to one profile.

import 'server-only';
import crypto from 'node:crypto';
import db from '@/core/db/db';

export interface HaloAnimation {
  id: string;
  name: string;
  /** How big the Lottie file is, in bytes. */
  size: number;
  createdAt: string;
}

const NAME_LIMIT = 60;
// A Lottie from Halo is a few KB to a few hundred KB. This stops a runaway file filling the database.
const MAX_BYTES = 3_000_000;

// The table is made the first time it is needed, not when this file loads (`next build` loads every
// route in many workers at once; the same reason as features/eclipse/server/figures.ts).
const g = globalThis as unknown as { haloAnimationsReady?: boolean };
function ready(): void {
  if (g.haloAnimationsReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS HaloAnimation (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      lottie TEXT NOT NULL,
      settings TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_halo_animation_user ON HaloAnimation (user_id, createdAt);
  `);
  g.haloAnimationsReady = true;
}

const COLUMNS = 'id, name, length(lottie) AS size, createdAt';

/** Keep an animation. `animation` is the Lottie file as an object; `settings` is how it was made. */
export function saveAnimation(userId: string, name: unknown, animation: unknown, settings: unknown): HaloAnimation {
  ready();
  if (animation === null || typeof animation !== 'object' || Array.isArray(animation)) throw new Error('That isn’t an animation.');
  const lottie = JSON.stringify(animation);
  if (lottie.length > MAX_BYTES) throw new Error('That animation is too big to save.');
  const title = (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '').slice(0, NAME_LIMIT) || 'Untitled animation';
  const recipe = settings !== null && typeof settings === 'object' ? JSON.stringify(settings).slice(0, MAX_BYTES) : '{}';
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare('INSERT INTO HaloAnimation (id, user_id, name, lottie, settings, createdAt) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, title, lottie, recipe, createdAt);
  return { id, name: title, size: lottie.length, createdAt };
}

/** A profile's saved animations, newest first. */
export function listAnimations(userId: string, limit = 100): HaloAnimation[] {
  ready();
  return db.prepare(`SELECT ${COLUMNS} FROM HaloAnimation WHERE user_id = ? ORDER BY createdAt DESC LIMIT ?`).all(userId, limit) as unknown as HaloAnimation[];
}

/** One saved animation, only if it belongs to this profile. */
export function getAnimation(userId: string, id: string): HaloAnimation | null {
  ready();
  return (db.prepare(`SELECT ${COLUMNS} FROM HaloAnimation WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as HaloAnimation | undefined) ?? null;
}

/** The Lottie file itself, as text. */
export function readAnimation(userId: string, id: string): string | null {
  ready();
  const row = db.prepare('SELECT lottie FROM HaloAnimation WHERE id = ? AND user_id = ?').get(id, userId) as { lottie: string } | undefined;
  return row?.lottie ?? null;
}

/** How it was made (the shape or template and its settings). */
export function animationSettings(userId: string, id: string): Record<string, unknown> | null {
  ready();
  const row = db.prepare('SELECT settings FROM HaloAnimation WHERE id = ? AND user_id = ?').get(id, userId) as { settings: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.settings) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** Give a saved animation a new name. False when there is no such animation. */
export function renameAnimation(userId: string, id: string, name: string): boolean {
  ready();
  const title = name.replace(/\s+/g, ' ').trim().slice(0, NAME_LIMIT);
  return title ? db.prepare('UPDATE HaloAnimation SET name = ? WHERE id = ? AND user_id = ?').run(title, id, userId).changes > 0 : false;
}

export function deleteAnimation(userId: string, id: string): boolean {
  ready();
  return db.prepare('DELETE FROM HaloAnimation WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
