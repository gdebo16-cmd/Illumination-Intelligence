// core/assets/assets.ts - the asset index (Project Twilight, step B1; docs/twilight/twilight-contract.md).
//
// An asset is one made thing: a picture, a video, a font, a 3D figure, and later a sound, an
// animation, a vector drawing or a shader. Each creator keeps its own things in its own table, with
// its own recipe (prompt, seed, layers…). This index is laid OVER those tables. It holds the eight
// things every asset remembers, whatever made it, so the library, the canvas and a Flicker can list
// and trace anything without knowing how Prism or Eclipse works inside:
//
//   Asset      id, user_id, type, plugin, made_by, flicker_id, title, status, createdAt
//   AssetLink  parent_id, child_id, relation      ("this video was animated from that picture")
//
// How it stays right: nothing is copied by hand. Each creator's plugin has an `assets(userId)`
// function that reports what that person has there now (features/<app>/plugin.ts), and syncAssets()
// brings the index in step with those reports: new things are added, changed titles and states are
// updated, deleted things are removed. It runs when the index is read, so the index cannot drift
// from the creators' tables, and it can be rebuilt from nothing at any time. An asset's id is the id
// its creator already gave it; nothing is migrated or renamed.
//
// The one thing only the index knows is WHO made an asset: the person by hand, or a Flicker.
// Creators' tables don't record that, so a tool a Flicker uses says so here (madeByFlicker).

import 'server-only';
import db from '@/core/db/db';
import { plugins } from '@/core/creators/plugin';

export const ASSET_TYPES = ['image', 'video', 'font', 'animation', 'figure', 'sound', 'vector', 'shader'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export type AssetStatus = 'working' | 'done' | 'failed';

/** What a creator reports about one of its things. */
export interface AssetRecord {
  /** The id the creator gave it. It is the asset's id everywhere. */
  id: string;
  type: AssetType;
  /** A short name to show: a picture's prompt, a font's name. */
  title: string;
  status: AssetStatus;
  createdAt: string;
}

/** "child was made from parent". */
export interface AssetLinkRecord {
  parentId: string;
  childId: string;
  /** How: edit, upscale, cutout, animate, smooth, to_3d, from_sketch … */
  relation: string;
}

/** An asset as the index holds it. */
export interface Asset extends AssetRecord {
  /** The creator that made it: the app's folder name in features/, e.g. "prism". */
  plugin: string;
  /** The person by hand, or a Flicker. */
  madeBy: 'person' | 'flicker';
  /** Which Flicker, when a Flicker made it. */
  flickerId: string | null;
}

/** One step up or down an asset's chain. */
export interface AssetRelative {
  relation: string;
  asset: Asset;
}

// The tables are made the first time they are needed, not when this file loads: `next build` loads
// every route in many workers at once (the same reason as features/eclipse/server/figures.ts).
const g = globalThis as unknown as { assetIndexReady?: boolean; assetIndexSynced?: Map<string, number> };
function ready(): void {
  if (g.assetIndexReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS Asset (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      plugin TEXT NOT NULL,
      made_by TEXT NOT NULL DEFAULT 'person',
      flicker_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'done',
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_asset_user ON Asset (user_id, createdAt);
    CREATE TABLE IF NOT EXISTS AssetLink (
      parent_id TEXT NOT NULL,
      child_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      PRIMARY KEY (parent_id, child_id, relation)
    );
    CREATE INDEX IF NOT EXISTS idx_asset_link_child ON AssetLink (child_id);
  `);
  g.assetIndexReady = true;
}

const COLUMNS = 'id, type, plugin, made_by AS madeBy, flicker_id AS flickerId, title, status, createdAt';
const TITLE_CHARS = 120;
const tidyTitle = (title: string) => title.replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS);

/** How long a sync stays fresh. Reads close together (a page loading its list and its links) share one. */
const FRESH_MS = 2000;

/**
 * Bring one profile's part of the index in step with what the creators hold now. Cheap enough to
 * run on every read; `force` skips the short "just did it" wait.
 */
export function syncAssets(userId: string, force = false): void {
  ready();
  const synced = (g.assetIndexSynced ??= new Map<string, number>());
  if (!force && Date.now() - (synced.get(userId) ?? 0) < FRESH_MS) return;

  // Ask every creator first, so a creator that fails leaves the index as it was.
  const reports = plugins()
    .filter((plugin) => plugin.assets)
    .map((plugin) => ({ plugin: plugin.app, ...plugin.assets!(userId) }));

  const upsert = db.prepare(
    `INSERT INTO Asset (id, user_id, type, plugin, title, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, type = excluded.type, plugin = excluded.plugin,
       title = excluded.title, status = excluded.status, createdAt = excluded.createdAt`,
  );
  const known = db.prepare('SELECT id FROM Asset WHERE user_id = ? AND plugin = ?');
  const remove = db.prepare('DELETE FROM Asset WHERE id = ?');
  const dropLinks = db.prepare('DELETE FROM AssetLink WHERE child_id IN (SELECT id FROM Asset WHERE user_id = ?)');
  const dropOrphans = db.prepare('DELETE FROM AssetLink WHERE parent_id = ? OR child_id = ?');
  const link = db.prepare('INSERT OR IGNORE INTO AssetLink (parent_id, child_id, relation) VALUES (?, ?, ?)');

  db.exec('BEGIN');
  try {
    const here = new Set<string>();
    for (const report of reports) {
      const reported = new Set<string>();
      for (const a of report.assets) {
        upsert.run(a.id, userId, a.type, report.plugin, tidyTitle(a.title), a.status, a.createdAt);
        reported.add(a.id);
        here.add(a.id);
      }
      // Anything this creator no longer has was deleted there: it leaves the index, with its links.
      for (const row of known.all(userId, report.plugin) as { id: string }[]) {
        if (reported.has(row.id)) continue;
        remove.run(row.id);
        dropOrphans.run(row.id, row.id);
      }
    }
    // Links are rebuilt whole: they are few, and a link is only kept while both ends still exist.
    dropLinks.run(userId);
    for (const report of reports) {
      for (const l of report.links) {
        if (l.parentId !== l.childId && here.has(l.parentId) && here.has(l.childId)) link.run(l.parentId, l.childId, l.relation);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  synced.set(userId, Date.now());
}

export interface AssetFilter {
  type?: AssetType;
  plugin?: string;
  limit?: number;
}

/** A profile's assets, newest first. */
export function listAssets(userId: string, filter: AssetFilter = {}): Asset[] {
  syncAssets(userId);
  const where = ['user_id = ?'];
  const values: (string | number)[] = [userId];
  if (filter.type) {
    where.push('type = ?');
    values.push(filter.type);
  }
  if (filter.plugin) {
    where.push('plugin = ?');
    values.push(filter.plugin);
  }
  values.push(Math.min(Math.max(1, filter.limit ?? 200), 2000));
  return db.prepare(`SELECT ${COLUMNS} FROM Asset WHERE ${where.join(' AND ')} ORDER BY createdAt DESC LIMIT ?`).all(...values) as unknown as Asset[];
}

/** One asset, only if it belongs to this profile. */
export function getAsset(userId: string, id: string): Asset | null {
  syncAssets(userId);
  return (db.prepare(`SELECT ${COLUMNS} FROM Asset WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as Asset | undefined) ?? null;
}

/** What an asset was made from (parents) and what was made from it (children). */
export function assetRelatives(userId: string, id: string): { parents: AssetRelative[]; children: AssetRelative[] } {
  syncAssets(userId);
  const prefixed = COLUMNS.replace(/(^|, )(\w+)/g, '$1a.$2');
  const side = (mine: 'child_id' | 'parent_id', theirs: 'child_id' | 'parent_id') =>
    (
      db
        .prepare(`SELECT l.relation AS relation, ${prefixed} FROM AssetLink l JOIN Asset a ON a.id = l.${theirs} WHERE l.${mine} = ? AND a.user_id = ? ORDER BY a.createdAt`)
        .all(id, userId) as unknown as (Asset & { relation: string })[]
    ).map(({ relation, ...asset }) => ({ relation, asset: asset as Asset }));
  return { parents: side('child_id', 'parent_id'), children: side('parent_id', 'child_id') };
}

/**
 * Note that a Flicker made this asset (a tool calls this straight after the creator saved it).
 * Without it an asset counts as made by the person. Does nothing for an id the creators don't have.
 */
export function madeByFlicker(userId: string, assetId: string, flickerId: string): void {
  if (!flickerId) return;
  try {
    syncAssets(userId, true); // the asset was only just made: make sure the index has it
    db.prepare("UPDATE Asset SET made_by = 'flicker', flicker_id = ? WHERE id = ? AND user_id = ?").run(flickerId, assetId, userId);
  } catch (err) {
    // Who made it is a note on the side: never let it fail the tool that made the thing.
    console.error('[assets] could not note who made', assetId, (err as Error).message);
  }
}
