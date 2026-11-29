// features/eclipse/server/exports.ts — a figure in another file format (STL for printing, USDZ, FBX, OBJ).
//
// Each export is a row in EclipseExport and a file in data/eclipse/exports/<id>.<ext>, made by
// Blender (features/eclipse/server/blender.ts) in the background. Asking for the same format with the same
// settings again gives back the one already made, so a second download is instant.
// Deleting a figure deletes its exports too (deleteExportsFor).

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import db from '@/core/db/db';
import { cleanPrint, findEclipseFormat, type EclipseFormat, type EclipsePrintOptions } from '@/features/eclipse/config';
import { FIGURE_FOLDER, figureFile, getFigure } from './figures';
import { runBlender } from './blender';

const EXPORT_DIR = path.join(FIGURE_FOLDER, 'exports');

const g = globalThis as unknown as { eclipseExportsReady?: boolean };
function ready(): void {
  if (g.eclipseExportsReady) return;
  fs.mkdirSync(EXPORT_DIR, { recursive: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS EclipseExport (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      figure_id TEXT NOT NULL,
      format TEXT NOT NULL,
      options TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'working',
      error TEXT,
      size_bytes INTEGER,
      info TEXT,
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eclipse_export_figure ON EclipseExport (user_id, figure_id);
  `);
  // A restart forgets jobs that were running.
  db.prepare(
    `UPDATE EclipseExport SET status = 'failed', error = 'Interrupted when the server restarted. Please try again.'
     WHERE status = 'working'`,
  ).run();
  g.eclipseExportsReady = true;
}

export interface EclipseExport {
  id: string;
  figureId: string;
  format: EclipseFormat;
  /** Print settings (STL only). */
  options: Partial<EclipsePrintOptions>;
  status: 'working' | 'done' | 'failed';
  error: string | null;
  sizeBytes: number | null;
  /** For a print file: its width, depth and height in millimetres. */
  sizeMm: [number, number, number] | null;
  createdAt: string;
  /** Where to download it from (null until it's done). */
  url: string | null;
}

type Row = { id: string; figureId: string; format: EclipseFormat; options: string; status: EclipseExport['status'];
  error: string | null; sizeBytes: number | null; info: string | null; createdAt: string };

const COLUMNS = 'id, figure_id AS figureId, format, options, status, error, size_bytes AS sizeBytes, info, createdAt';

const toExport = (row: Row): EclipseExport => {
  const info = row.info ? (JSON.parse(row.info) as { size?: [number, number, number] }) : null;
  return {
    id: row.id,
    figureId: row.figureId,
    format: row.format,
    options: JSON.parse(row.options || '{}'),
    status: row.status,
    error: row.error,
    sizeBytes: row.sizeBytes,
    sizeMm: row.format === 'stl' && info?.size ? info.size : null,
    createdAt: row.createdAt,
    url: row.status === 'done' ? `/api/eclipse/exports/${row.id}` : null,
  };
};

const filePath = (id: string, format: EclipseFormat) => path.join(EXPORT_DIR, `${id}.${findEclipseFormat(format)!.ext}`);

/** Start making a figure in another format (or give back the matching one already made or being made). */
export function startExport(userId: string, figureId: string, format: EclipseFormat, rawOptions: unknown): EclipseExport {
  ready();
  const figure = getFigure(userId, figureId);
  if (!figure || figure.status !== 'done') throw new Error('That figure isn’t finished yet.');
  if (!findEclipseFormat(format)) throw new Error('Unknown format.');
  const options = format === 'stl' ? cleanPrint(rawOptions) : {};
  const optionsJson = JSON.stringify(options);

  const existing = db
    .prepare(`SELECT ${COLUMNS} FROM EclipseExport WHERE user_id = ? AND figure_id = ? AND format = ? AND options = ?
              AND status != 'failed' ORDER BY createdAt DESC LIMIT 1`)
    .get(userId, figureId, format, optionsJson) as Row | undefined;
  if (existing && (existing.status === 'working' || fs.existsSync(filePath(existing.id, format)))) return toExport(existing);

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO EclipseExport (id, user_id, figure_id, format, options, status, createdAt) VALUES (?, ?, ?, ?, ?, 'working', ?)`,
  ).run(id, userId, figureId, format, optionsJson, new Date().toISOString());

  void runBlender({ input: figureFile(figureId, 'model'), output: filePath(id, format), task: format, options })
    .then((result) => {
      db.prepare(`UPDATE EclipseExport SET status = 'done', size_bytes = ?, info = ? WHERE id = ?`).run(
        result.bytes, JSON.stringify({ size: result.size, triangles: result.trianglesAfter }), id,
      );
    })
    .catch((err: unknown) => {
      console.error('Eclipse export error:', err);
      db.prepare(`UPDATE EclipseExport SET status = 'failed', error = ? WHERE id = ?`).run((err as Error).message, id);
    });

  return toExport(db.prepare(`SELECT ${COLUMNS} FROM EclipseExport WHERE id = ?`).get(id) as Row);
}

/** A figure's exports, newest first. */
export function listExports(userId: string, figureId: string): EclipseExport[] {
  ready();
  const rows = db
    .prepare(`SELECT ${COLUMNS} FROM EclipseExport WHERE user_id = ? AND figure_id = ? ORDER BY createdAt DESC LIMIT 30`)
    .all(userId, figureId) as Row[];
  return rows.map(toExport);
}

/** The file to download, with a friendly name. */
export function readExport(userId: string, id: string): { file: Buffer; fileName: string; mime: string } | null {
  ready();
  const row = db.prepare(`SELECT ${COLUMNS} FROM EclipseExport WHERE user_id = ? AND id = ?`).get(userId, id) as Row | undefined;
  if (!row || row.status !== 'done') return null;
  const format = findEclipseFormat(row.format)!;
  const file = filePath(row.id, row.format);
  if (!fs.existsSync(file)) return null;
  const figure = getFigure(userId, row.figureId);
  const base = (figure?.name ?? 'figure').replace(/[^\w -]+/g, '').trim().slice(0, 50) || 'figure';
  const options = JSON.parse(row.options || '{}') as Partial<EclipsePrintOptions>;
  const suffix = row.format === 'stl' && options.heightMm ? ` ${options.heightMm}mm` : '';
  return { file: fs.readFileSync(file), fileName: `${base}${suffix}.${format.ext}`, mime: format.mime };
}

/** Remove every export of a figure (when the figure is deleted). */
export function deleteExportsFor(userId: string, figureId: string): void {
  ready();
  const rows = db.prepare(`SELECT id, format FROM EclipseExport WHERE user_id = ? AND figure_id = ?`).all(userId, figureId) as {
    id: string; format: EclipseFormat;
  }[];
  for (const row of rows) fs.rmSync(filePath(row.id, row.format), { force: true });
  db.prepare('DELETE FROM EclipseExport WHERE user_id = ? AND figure_id = ?').run(userId, figureId);
}
