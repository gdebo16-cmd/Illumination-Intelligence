// features/prism/server/images.ts — saving and finding Prism's pictures.
//
// Each picture is two things:
//   - the PNG file, in data/prism/images/<id>.png
//   - a row in the PrismImage table: who made it, and the prompt/style/seed/size/model used

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '@/core/db/db';
import type { ImageResult } from './comfy';

const IMAGE_DIR = path.join(process.cwd(), 'data', 'prism', 'images');
fs.mkdirSync(IMAGE_DIR, { recursive: true });

export interface PrismImage {
  id: string;
  prompt: string;
  style: string;
  seed: number;
  width: number;
  height: number;
  seconds: number | null;
  /** The model that painted it: an id from features/prism/config/models.ts. */
  model: string;
  /** What the prompt expander turned your prompt into. null when it wasn't used. */
  expandedPrompt: string | null;
  /**
   * 'create' = made from words; 'edit' = an edited picture (prompt is the instruction);
   * 'upscale' = a bigger copy of another picture (it keeps that picture's prompt and settings);
   * 'cutout' = a copy with the background removed, so only the subject is left on see-through.
   */
  mode: 'create' | 'edit' | 'upscale' | 'cutout';
  /** For an edit, an upscale or a cut-out of one of your Prism pictures: which one. */
  sourceId: string | null;
  /** A name given to it afterwards (by you or a Flicker). Null while it goes by its prompt. */
  title: string | null;
  createdAt: string;
  /** Where the browser loads the picture from. */
  url: string;
}

type Row = Omit<PrismImage, 'url'>;
const withUrl = (row: Row): PrismImage => ({ ...row, url: `/api/prism/images/${row.id}` });

/**
 * Save a finished picture and its details. Pass `from` when it was made from another picture:
 * by editing it (the usual case), making it bigger ('upscale'), or removing its background ('cutout').
 */
export function saveImage(
  userId: string,
  prompt: string,
  style: string,
  result: Omit<ImageResult, 'machine'>,
  from?: { sourceId: string | null; mode?: 'edit' | 'upscale' | 'cutout' },
): PrismImage {
  const mode = from ? (from.mode ?? 'edit') : 'create';
  const sourceId = from?.sourceId ?? null;
  const id = crypto.randomUUID();
  const file = path.join(IMAGE_DIR, `${id}.png`);
  fs.writeFileSync(file, result.image);

  const createdAt = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO PrismImage (id, user_id, prompt, style, seed, width, height, seconds, model, expanded_prompt, mode, source_id, createdAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, userId, prompt, style, result.seed, result.width, result.height, result.seconds, result.model, result.expandedPrompt,
      mode, sourceId, createdAt,
    );
  } catch (err) {
    // Don't leave a picture file behind with no record of it.
    fs.rmSync(file, { force: true });
    throw err;
  }

  return withUrl({
    id, prompt, style, seed: result.seed, width: result.width, height: result.height, seconds: result.seconds,
    model: result.model, expandedPrompt: result.expandedPrompt, mode, sourceId, title: null, createdAt,
  });
}

/** A profile's pictures, newest first. */
export function listImages(userId: string, limit = 60): PrismImage[] {
  const rows = db
    .prepare(
      `SELECT id, prompt, style, seed, width, height, seconds, model, expanded_prompt AS expandedPrompt, mode,
              source_id AS sourceId, title, createdAt
       FROM PrismImage WHERE user_id = ? ORDER BY createdAt DESC LIMIT ?`,
    )
    .all(userId, limit) as Row[];
  return rows.map(withUrl);
}

/** One picture's details, only if it belongs to this profile. */
export function getImage(userId: string, id: string): PrismImage | null {
  const row = db
    .prepare(
      `SELECT id, prompt, style, seed, width, height, seconds, model, expanded_prompt AS expandedPrompt, mode,
              source_id AS sourceId, title, createdAt
       FROM PrismImage WHERE id = ? AND user_id = ?`,
    )
    .get(id, userId) as Row | undefined;
  return row ? withUrl(row) : null;
}

/** Give a picture a name. Its prompt, which is how it was made, is not touched. False when there is no such picture. */
export function renameImage(userId: string, id: string, title: string): boolean {
  return db.prepare('UPDATE PrismImage SET title = ? WHERE id = ? AND user_id = ?').run(title.trim().slice(0, 120) || null, id, userId).changes > 0;
}

/**
 * Delete one picture for good: its row and its PNG file. Only if it belongs to this profile.
 * Returns false when there's no such picture. (Edits, bigger copies and videos made from it
 * are separate pictures with their own files, so they stay.)
 */
export function deleteImage(userId: string, id: string): boolean {
  const gone = db.prepare('DELETE FROM PrismImage WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  // The id comes from the address; only touch the file once the row proved it's a real picture.
  if (gone) fs.rmSync(path.join(IMAGE_DIR, `${id}.png`), { force: true });
  return gone;
}

/** The PNG file for one picture, only if it belongs to this profile. */
export function readImageFile(userId: string, id: string): Buffer | null {
  const row = db.prepare('SELECT user_id FROM PrismImage WHERE id = ?').get(id) as { user_id: string } | undefined;
  if (!row || row.user_id !== userId) return null;
  const file = path.join(IMAGE_DIR, `${id}.png`);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}
