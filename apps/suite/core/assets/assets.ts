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
// updated, deleted things are removed. It runs when the index is read (at most once every two
// seconds, so a list can be that far behind), so the index does not drift from the creators' tables,
// and it can be rebuilt from them at any time. An asset's id is the id
// its creator already gave it; nothing is migrated or renamed.
//
// The one thing only the index knows is WHO made an asset: the person by hand, or a Flicker.
// Creators' tables don't record that, so a tool a Flicker uses says so here (madeByFlicker). It is
// also the one thing a rebuild cannot bring back: an index started again from nothing lists every
// asset as made by the person.

import 'server-only';
import db from '@/core/db/db';
import { pluginOf, plugins, type AssetFiles } from '@/core/creators/plugin';

export const ASSET_TYPES = ['image', 'video', 'font', 'animation', 'figure', 'sound', 'vector', 'shader', 'plan'] as const;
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
 * run on every read: when nothing has changed it writes nothing. `force` skips the short "just did
 * it" wait.
 */
export function syncAssets(userId: string, force = false): void {
  ready();
  const synced = (g.assetIndexSynced ??= new Map<string, number>());
  if (!force && Date.now() - (synced.get(userId) ?? 0) < FRESH_MS) return;

  const reporting = plugins().filter((plugin) => plugin.assets);

  // Only rows that really changed are written (the WHERE), so an unchanged sync touches nothing.
  const upsert = db.prepare(
    `INSERT INTO Asset (id, user_id, type, plugin, title, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, type = excluded.type, plugin = excluded.plugin,
       title = excluded.title, status = excluded.status, createdAt = excluded.createdAt
     WHERE Asset.user_id IS NOT excluded.user_id OR Asset.type IS NOT excluded.type OR Asset.plugin IS NOT excluded.plugin
        OR Asset.title IS NOT excluded.title OR Asset.status IS NOT excluded.status OR Asset.createdAt IS NOT excluded.createdAt`,
  );
  const known = db.prepare('SELECT id FROM Asset WHERE user_id = ? AND plugin = ?');
  const remove = db.prepare('DELETE FROM Asset WHERE id = ?');
  const dropOrphans = db.prepare('DELETE FROM AssetLink WHERE parent_id = ? OR child_id = ?');
  const everyId = db.prepare('SELECT id FROM Asset WHERE user_id = ?');
  const linksOf = db.prepare(
    `SELECT l.parent_id AS parentId, l.child_id AS childId, l.relation AS relation
     FROM AssetLink l JOIN Asset a ON a.id = l.child_id WHERE a.user_id = ? AND a.plugin = ?`,
  );
  const link = db.prepare('INSERT OR IGNORE INTO AssetLink (parent_id, child_id, relation) VALUES (?, ?, ?)');
  const unlink = db.prepare('DELETE FROM AssetLink WHERE parent_id = ? AND child_id = ? AND relation = ?');
  const key = (l: AssetLinkRecord) => `${l.parentId}\n${l.childId}\n${l.relation}`;

  // Three steps, in this order, because the dev server and the live server share one database and
  // either may add something at any moment:
  //   1. note what the index holds now;
  //   2. ask the creators what they have (outside any transaction: a creator may be reached through
  //      a different database connection, which a transaction held here would lock out);
  //   3. write. Something is only removed if it was in the index at step 1 AND no creator reported
  //      it at step 2. So a thing another server added in between is never removed by mistake, and
  //      the note of who made it is not lost.
  const before = new Map(reporting.map((plugin) => [plugin.app, new Set((known.all(userId, plugin.app) as { id: string }[]).map((row) => row.id))]));
  const reports = reporting.map((plugin) => ({ plugin: plugin.app, ...plugin.assets!(userId) }));

  // IMMEDIATE: take the right to write at once (waiting for another server if need be), so the
  // writes below are one step that cannot fail halfway for lack of it.
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const report of reports) {
      const reported = new Set<string>();
      for (const a of report.assets) {
        upsert.run(a.id, userId, a.type, report.plugin, tidyTitle(a.title), a.status, a.createdAt);
        reported.add(a.id);
      }
      // Anything this creator no longer has was deleted there: it leaves the index, with its links.
      for (const id of before.get(report.plugin) ?? []) {
        if (reported.has(id)) continue;
        remove.run(id);
        dropOrphans.run(id, id);
      }
    }
    // Links, one creator at a time, and only for the creators that reported: a creator this server
    // doesn't know (an older build) keeps the links it has. A link is kept while its child is one
    // of that creator's things and its parent is any asset of this profile, from any creator.
    const mine = new Set((everyId.all(userId) as { id: string }[]).map((row) => row.id));
    for (const report of reports) {
      const children = new Set(report.assets.map((a) => a.id));
      const wanted = new Map<string, AssetLinkRecord>();
      for (const l of report.links) {
        if (l.parentId !== l.childId && children.has(l.childId) && mine.has(l.parentId)) wanted.set(key(l), l);
      }
      for (const have of linksOf.all(userId, report.plugin) as unknown as AssetLinkRecord[]) {
        if (!wanted.delete(key(have))) unlink.run(have.parentId, have.childId, have.relation); // no longer true
      }
      for (const l of wanted.values()) link.run(l.parentId, l.childId, l.relation); // new
    }
    db.exec('COMMIT');
  } catch (err) {
    // SQLite may already have ended the transaction itself (a full disk, say): then there is nothing to undo.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
  synced.set(userId, Date.now());
}

export interface AssetFilter {
  type?: AssetType;
  plugin?: string;
  /** Only the latest of each chain: leave out anything that something else was made from. */
  latest?: boolean;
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
  if (filter.latest) where.push('NOT EXISTS (SELECT 1 FROM AssetLink l WHERE l.parent_id = Asset.id)');
  values.push(Math.min(Math.max(1, Math.floor(filter.limit ?? 200)), 2000));
  return db.prepare(`SELECT ${COLUMNS} FROM Asset WHERE ${where.join(' AND ')} ORDER BY createdAt DESC LIMIT ?`).all(...values) as unknown as Asset[];
}

/** One asset, only if it belongs to this profile. */
export function getAsset(userId: string, id: string): Asset | null {
  syncAssets(userId);
  const find = () => (db.prepare(`SELECT ${COLUMNS} FROM Asset WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as Asset | undefined) ?? null;
  const found = find();
  if (found) return found;
  // Not there: it may have been made in the last two seconds, so look again with a fresh sync.
  syncAssets(userId, true);
  return find();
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

/**
 * Give an asset a new name. The creator that made it keeps the name (the index only repeats what
 * creators report), so this asks that creator's plugin and then brings the index in step.
 * Gives back the renamed asset, or throws with a plain reason.
 */
export function renameAsset(userId: string, id: string, title: string): Asset {
  const asset = getAsset(userId, id);
  if (!asset) throw new Error('Nothing with that id was found.');
  const name = tidyTitle(title);
  if (!name) throw new Error('Give it a name.');
  const rename = pluginOf(asset.plugin)?.rename;
  if (!rename) throw new Error(`${pluginOf(asset.plugin)?.name ?? asset.plugin} cannot rename its things yet.`);
  if (!rename(userId, id, name)) throw new Error('Nothing with that id was found.');
  syncAssets(userId, true);
  return getAsset(userId, id) ?? { ...asset, title: name };
}

/** Whether an asset can be deleted through the index, and what else would go with it. */
export function removalOf(userId: string, asset: Asset): { possible: boolean; note: string | null } {
  const plugin = pluginOf(asset.plugin);
  return { possible: Boolean(plugin?.remove), note: plugin?.removalNote?.(userId, asset.id) ?? null };
}

/**
 * Delete an asset for good: the creator that made it deletes it and its files, and the index
 * follows. This does not ask anyone; whoever calls it must already have the person's OK
 * (a Flicker's delete_assets tool shows an approval card first, core/creators/library.ts).
 */
export function deleteAsset(userId: string, id: string): 'deleted' | 'working' | 'missing' | 'cannot' {
  const asset = getAsset(userId, id);
  if (!asset) return 'missing';
  const remove = pluginOf(asset.plugin)?.remove;
  if (!remove) return 'cannot';
  const result = remove(userId, id);
  if (result === 'deleted') syncAssets(userId, true);
  return result;
}

/** How an asset was made, from the creator that made it (its recipe stays there). Null when unknown. */
export function assetRecipe(userId: string, id: string): Record<string, unknown> | null {
  const asset = getAsset(userId, id);
  return asset ? (pluginOf(asset.plugin)?.recipe?.(userId, id) ?? null) : null;
}

/** An asset as a file, from the creator that made it. Null when it isn't this profile's, or its creator keeps no file. */
export function assetFiles(userId: string, id: string): AssetFiles | null {
  const asset = getAsset(userId, id);
  return asset ? (pluginOf(asset.plugin)?.files?.(userId, id) ?? null) : null;
}
