// features/eclipse/server/figures.ts — saving, listing and making Eclipse's 3D figures.
//
// Each figure is three things:
//   - a row in the EclipseFigure table: who made it, from which picture, how it went
//   - the picture it was made from, in data/eclipse/<id>-source.png
//   - the finished figure, in data/eclipse/<id>.glb (once it's done)
//   - once someone has asked for a quick look at it: that picture and what the file holds, in
//     data/eclipse/<id>-look.png and <id>-look.json (quick-look.ts). They can be made again at any time.
//
// Figures are made in the background, like Prism's pictures (features/prism/server/imageJobs.ts):
//   1. startFigure() saves the picture, writes a row with status 'working' and answers right away;
//   2. the GPU queue makes the figure, saves the .glb and marks the row 'done' (or 'failed');
//   3. the page checks GET /api/eclipse/figures every few seconds until it's done.
// So leaving the app on the phone doesn't stop anything.

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '@/core/db/db';
import { gpuQueue } from '@/core/queue/queue';
import { ranOutOfMemory } from '@/core/queue/gpu/comfy-client';
import { findEclipseQuality, type EclipseQualityId } from '@/features/eclipse/config';
import { cleanEdits, type EclipseEdits } from '@/features/eclipse/config';
import { figureNeeds, makeFigure } from './figure';
import { runBlender } from './blender';
import { drawFigure, type FigureFacts } from './quick-look';

const FIGURE_DIR = path.join(process.cwd(), 'data', 'eclipse');

// The table is set up the first time it's needed, not when this file loads (`next build` loads
// every route in many workers at once; see features/prism/server/imageJobs.ts). That first use also marks
// figures left 'working' by a server that has since stopped as failed: its GPU queue is gone. Only
// those: the dev server and the live server share this database, and a figure the OTHER server is
// still making must be left alone. Each figure records the process that started it (owner_pid).
const g = globalThis as unknown as { eclipseFiguresReady?: boolean };
function ready(): void {
  if (g.eclipseFiguresReady) return;
  fs.mkdirSync(FIGURE_DIR, { recursive: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS EclipseFigure (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      source_image_id TEXT,
      quality TEXT NOT NULL,
      remove_background INTEGER NOT NULL DEFAULT 1,
      seed INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'working',
      error TEXT,
      seconds REAL,
      machine TEXT,
      size_bytes INTEGER,
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eclipse_figure_user ON EclipseFigure (user_id, createdAt);
  `);
  // Added with the Blender edits: 'make' = made from a picture, 'edit' = an edited copy of another figure.
  const columns = (db.prepare('PRAGMA table_info(EclipseFigure)').all() as { name: string }[]).map((c) => c.name);
  if (!columns.includes('mode')) db.exec("ALTER TABLE EclipseFigure ADD COLUMN mode TEXT NOT NULL DEFAULT 'make'");
  if (!columns.includes('source_figure_id')) db.exec('ALTER TABLE EclipseFigure ADD COLUMN source_figure_id TEXT');
  if (!columns.includes('edits')) db.exec('ALTER TABLE EclipseFigure ADD COLUMN edits TEXT');
  if (!columns.includes('owner_pid')) db.exec('ALTER TABLE EclipseFigure ADD COLUMN owner_pid INTEGER');
  const interrupted = db.prepare(
    `UPDATE EclipseFigure SET status = 'failed', error = 'This figure was interrupted when the server restarted. Please try again.'
     WHERE id = ? AND status = 'working'`,
  );
  for (const row of db.prepare("SELECT id, owner_pid AS pid FROM EclipseFigure WHERE status = 'working'").all() as { id: string; pid: number | null }[]) {
    if (!stillRunning(row.pid)) interrupted.run(row.id);
  }
  g.eclipseFiguresReady = true;
}

/** Is the server process that started a figure still running? (A figure from before owner_pid was recorded counts as not.) */
function stillRunning(pid: number | null): boolean {
  if (!pid) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0); // signal 0 sends nothing: it only asks whether the process exists
    return true;
  } catch (err) {
    // EPERM means it exists but belongs to someone else; anything else means it is gone.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// A figure still 'working' after this long is given up on (it can wait behind videos).
const GIVE_UP_MINUTES = 90;

export interface EclipseFigure {
  id: string;
  name: string;
  /** The Prism picture it was made from, when it came from Prism. */
  sourceImageId: string | null;
  /** 'make' = made from a picture; 'edit' = an edited copy of another figure (made with Blender). */
  mode: 'make' | 'edit';
  /** For an edit: the figure it's a copy of. */
  sourceFigureId: string | null;
  /** For an edit: what was changed. */
  edits: EclipseEdits | null;
  quality: EclipseQualityId;
  removeBackground: boolean;
  seed: number;
  status: 'working' | 'done' | 'failed';
  error: string | null;
  seconds: number | null;
  machine: string | null;
  sizeBytes: number | null;
  createdAt: string;
  /** Seconds since it started, by the server's clock. */
  age: number;
  /** Where the browser loads the picture it was made from. */
  sourceUrl: string;
  /** Where the browser loads the .glb (null until it's done). */
  modelUrl: string | null;
}

type Row = Omit<EclipseFigure, 'age' | 'sourceUrl' | 'modelUrl' | 'removeBackground' | 'edits'> & {
  removeBackground: number;
  edits: string | null;
};

const COLUMNS = `id, name, source_image_id AS sourceImageId, quality, remove_background AS removeBackground, seed,
  status, error, seconds, machine, size_bytes AS sizeBytes, createdAt,
  mode, source_figure_id AS sourceFigureId, edits`;

const toFigure = (row: Row): EclipseFigure => ({
  ...row,
  removeBackground: Boolean(row.removeBackground),
  edits: row.edits ? (JSON.parse(row.edits) as EclipseEdits) : null,
  age: Math.max(0, (Date.now() - Date.parse(row.createdAt)) / 1000),
  sourceUrl: `/api/eclipse/figures/${row.id}/source`,
  modelUrl: row.status === 'done' ? `/api/eclipse/figures/${row.id}/model` : null,
});

const sourcePath = (id: string) => path.join(FIGURE_DIR, `${id}-source.png`);
const modelPath = (id: string) => path.join(FIGURE_DIR, `${id}.glb`);

const lookPath = (id: string, kind: 'png' | 'json') => path.join(FIGURE_DIR, `${id}-look.${kind}`);

/** Where a figure's files live (for features/eclipse/server/exports.ts). */
export const figureFile = (id: string, kind: 'source' | 'model') => (kind === 'source' ? sourcePath(id) : modelPath(id));
export const FIGURE_FOLDER = FIGURE_DIR;

/** The plain-English reason a figure didn't work. */
export function friendlyFigureError(err: unknown): string {
  const message = (err as Error)?.message ?? 'Unknown error';
  if (/fetch failed|ECONNREFUSED/i.test(message)) return 'ComfyUI isn’t running. Start it with run_nvidia_gpu.bat and try again.';
  if (/value_not_in_list|missing|doesn’t have|isn’t downloaded/i.test(message) && /safetensors/i.test(message)) {
    const files = [...new Set(message.match(/[\w.-]+\.safetensors/gi) ?? [])];
    return `Eclipse’s 3D model files aren’t in ComfyUI yet${files.length ? ` (missing ${files.join(', ')})` : ''}. See docs/eclipse.md for what to download.`;
  }
  if (/does not exist|not found/i.test(message) && /node|Trellis/i.test(message)) {
    return 'This ComfyUI doesn’t know TRELLIS.2 yet. Update ComfyUI and try again.';
  }
  if (ranOutOfMemory(err) || /out of memory|allocation on device/i.test(message)) {
    return 'The computer ran out of memory for this figure. Close a few programs, or try Quick quality.';
  }
  return message || 'Something went wrong.';
}

export interface StartFigure {
  /** The picture, already turned into a PNG. */
  png: Buffer;
  name: string;
  sourceImageId: string | null;
  quality: EclipseQualityId;
  removeBackground: boolean;
}

/** Order a figure. Returns straight away with status 'working'; it's made in the background. */
export function startFigure(userId: string, options: StartFigure): EclipseFigure {
  ready();
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const seed = Math.floor(Math.random() * 2 ** 31);
  const quality = findEclipseQuality(options.quality);
  fs.writeFileSync(sourcePath(id), options.png);
  db.prepare(
    `INSERT INTO EclipseFigure (id, user_id, name, source_image_id, quality, remove_background, seed, status, createdAt, owner_pid)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'working', ?, ?)`,
  ).run(id, userId, options.name, options.sourceImageId, quality.id, options.removeBackground ? 1 : 0, seed, createdAt, process.pid);

  // Not awaited on purpose: this keeps going after the page gets its answer.
  void gpuQueue
    .add(
      (worker) => makeFigure({ png: options.png, quality, removeBackground: options.removeBackground, seed }, worker),
      'high',
      'comfy',
      { userId, needs: figureNeeds() },
    )
    .then((result) => {
      fs.writeFileSync(modelPath(id), result.glb);
      db.prepare(`UPDATE EclipseFigure SET status = 'done', seconds = ?, machine = ?, size_bytes = ?, seed = ? WHERE id = ?`).run(
        result.seconds, result.machine, result.glb.length, result.seed, id,
      );
      console.log(`Eclipse: figure ${id} saved (${(result.glb.length / 1e6).toFixed(1)} MB, made on ${result.machine} in ${result.seconds.toFixed(0)}s).`);
    })
    .catch((err: unknown) => {
      console.error('Eclipse figure error:', err);
      db.prepare(`UPDATE EclipseFigure SET status = 'failed', error = ? WHERE id = ?`).run(friendlyFigureError(err), id);
    });

  return getFigure(userId, id)!;
}

/**
 * Make an edited copy of a finished figure with Blender (turn, simplify, recolour…; see
 * features/eclipse/config.ts). The copy is a new figure, so the original stays as it was. Like startFigure,
 * it answers straight away with status 'working'.
 */
export function startEditedFigure(userId: string, sourceId: string, rawEdits: unknown): EclipseFigure {
  ready();
  const source = getFigure(userId, sourceId);
  if (!source || source.status !== 'done') throw new Error('That figure isn’t finished yet.');
  const edits = cleanEdits(rawEdits);
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  fs.copyFileSync(sourcePath(source.id), sourcePath(id));
  const name = source.name.endsWith(' (edited)') ? source.name : `${source.name.slice(0, 71)} (edited)`;
  db.prepare(
    `INSERT INTO EclipseFigure (id, user_id, name, source_image_id, quality, remove_background, seed, status, createdAt,
       mode, source_figure_id, edits, owner_pid)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'working', ?, 'edit', ?, ?, ?)`,
  ).run(id, userId, name, source.sourceImageId, source.quality, source.removeBackground ? 1 : 0, source.seed, createdAt,
    source.id, JSON.stringify(edits), process.pid);

  const started = Date.now();
  void runBlender({ input: modelPath(source.id), output: modelPath(id), task: 'edit', options: { ...edits } })
    .then((result) => {
      db.prepare(`UPDATE EclipseFigure SET status = 'done', seconds = ?, machine = ?, size_bytes = ? WHERE id = ?`).run(
        (Date.now() - started) / 1000, `Blender ${result.blender}`, result.bytes, id,
      );
    })
    .catch((err: unknown) => {
      console.error('Eclipse edit error:', err);
      db.prepare(`UPDATE EclipseFigure SET status = 'failed', error = ? WHERE id = ?`).run((err as Error).message, id);
    });

  return getFigure(userId, id)!;
}

/**
 * Save an already-made .glb as a new edited copy of a finished figure (the original stays).
 * Used by Flicker blender_run when save_as_figure is set.
 */
export function saveEditedFigureFromGlb(userId: string, sourceId: string, glbPath: string, name?: string): EclipseFigure {
  ready();
  const source = getFigure(userId, sourceId);
  if (!source || source.status !== 'done') throw new Error('That figure isn’t finished yet.');
  if (!fs.existsSync(glbPath)) throw new Error('The new .glb was not found.');
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  if (fs.existsSync(sourcePath(source.id))) fs.copyFileSync(sourcePath(source.id), sourcePath(id));
  fs.copyFileSync(glbPath, modelPath(id));
  const bytes = fs.statSync(modelPath(id)).size;
  const label = (name?.trim() || (source.name.endsWith(' (edited)') ? source.name : `${source.name.slice(0, 71)} (edited)`)).slice(0, 80);
  db.prepare(
    `INSERT INTO EclipseFigure (id, user_id, name, source_image_id, quality, remove_background, seed, status, createdAt,
       mode, source_figure_id, size_bytes, machine)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?, 'edit', ?, ?, ?)`,
  ).run(
    id, userId, label, source.sourceImageId, source.quality, source.removeBackground ? 1 : 0, source.seed, createdAt,
    source.id, bytes, 'Blender',
  );
  return getFigure(userId, id)!;
}

/** A profile's figures, newest first. */
export function listFigures(userId: string, limit = 60): EclipseFigure[] {
  ready();
  const giveUp = new Date(Date.now() - GIVE_UP_MINUTES * 60_000).toISOString();
  db.prepare(
    `UPDATE EclipseFigure SET status = 'failed', error = 'This figure took too long and was given up on. Please try again.'
     WHERE user_id = ? AND status = 'working' AND createdAt < ?`,
  ).run(userId, giveUp);
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM EclipseFigure WHERE user_id = ? ORDER BY createdAt DESC LIMIT ?`)
    .all(userId, limit) as Row[];
  return rows.map(toFigure);
}

export function getFigure(userId: string, id: string): EclipseFigure | null {
  ready();
  const row = db.prepare(`SELECT ${COLUMNS} FROM EclipseFigure WHERE user_id = ? AND id = ?`).get(userId, id) as Row | undefined;
  return row ? toFigure(row) : null;
}

/** Give a figure a new name. False when there is no such figure. */
export function renameFigure(userId: string, id: string, name: string): boolean {
  ready();
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 80);
  return clean ? db.prepare('UPDATE EclipseFigure SET name = ? WHERE user_id = ? AND id = ?').run(clean, userId, id).changes > 0 : false;
}

/** Delete a figure and its files. A figure still being made can't be deleted (the queue would save it anyway). */
export function deleteFigure(userId: string, id: string): 'deleted' | 'missing' | 'working' {
  const figure = getFigure(userId, id);
  if (!figure) return 'missing';
  if (figure.status === 'working') return 'working';
  db.prepare('DELETE FROM EclipseFigure WHERE user_id = ? AND id = ?').run(userId, id);
  for (const file of [sourcePath(id), modelPath(id), lookPath(id, 'png'), lookPath(id, 'json')]) fs.rmSync(file, { force: true });
  return 'deleted';
}

/**
 * A quick look at a finished figure: one picture with four views, and what the file holds. It is
 * drawn here from the .glb (quick-look.ts), in about a second, with no Blender and no graphics
 * card. A finished figure never changes (an edit makes a new figure), so the picture is kept and
 * the next look is instant. Null when this profile has no such finished figure.
 */
export async function figureLook(userId: string, id: string): Promise<{ png: Buffer; facts: FigureFacts } | null> {
  const figure = getFigure(userId, id);
  if (!figure || figure.status !== 'done' || !fs.existsSync(modelPath(id))) return null;
  try {
    return { png: fs.readFileSync(lookPath(id, 'png')), facts: JSON.parse(fs.readFileSync(lookPath(id, 'json'), 'utf8')) as FigureFacts };
  } catch {
    // not drawn yet (or a kept file was damaged): draw it now
  }
  const look = await drawFigure(fs.readFileSync(modelPath(id)));
  fs.writeFileSync(lookPath(id, 'png'), look.png);
  fs.writeFileSync(lookPath(id, 'json'), JSON.stringify(look.facts));
  return look;
}

/** One of a figure's files, when it belongs to this profile. */
export function readFigureFile(userId: string, id: string, kind: 'source' | 'model'): Buffer | null {
  if (!getFigure(userId, id)) return null;
  const file = kind === 'source' ? sourcePath(id) : modelPath(id);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}
