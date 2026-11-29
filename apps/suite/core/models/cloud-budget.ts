// core/models/cloud-budget.ts — monthly cloud limits, shared by everyone in the house.
//
// Three separate pots, because they're three separate wallets:
//   chat  — Cloud Fish in Lumen and Umbra (your Ollama subscription's monthly allowance)
//   prism — Prism's Cloud Painting and Cloud Movies (prepaid Comfy credits)
//   claude — Claude for Flickers (the Claude plan's monthly API credit; core/models/claude.ts)
// Every online job is written down with what it's estimated to cost (core/models/cloud-prices.ts).
// Once a pot's total for this calendar month reaches its limit, that pot's jobs are refused until
// the 1st of next month, or until the limit is raised. Local models are never affected.
//
// Prism knows a job's price before it starts, so it RESERVES it first: a job that would go over
// the limit never starts. Cloud Fish only knows its cost after the reply, so it's checked before
// and recorded after.
//
// "On pace" is gentler than the limit: Auto only chooses Cloud Fish while this month's spending
// is roughly in step with how much of the month has gone (core/models/cloud-model.ts, autoCloudModel).
//
// Keeps its own two tables in data/dev.db, through its own connection, so it doesn't depend on
// core/db/db.ts.

import 'server-only';
// @ts-expect-error - node:sqlite types
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_MONTHLY_LIMITS } from './cloud-prices.ts';

export type CloudPot = 'chat' | 'prism' | 'claude';
export const POT_NAMES: Record<CloudPot, string> = { chat: 'Cloud Fish', prism: 'Prism’s cloud models', claude: 'Claude' };
const POTS: CloudPot[] = ['chat', 'prism', 'claude'];

const DATA_DIR = path.join(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'dev.db'));
db.exec('PRAGMA busy_timeout = 10000');
db.exec(`
  CREATE TABLE IF NOT EXISTS CloudSpend (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    month      TEXT    NOT NULL,              -- "2026-11", in this computer's time zone
    usd        REAL    NOT NULL,              -- estimated cost in dollars
    what       TEXT    NOT NULL,              -- e.g. "Cloud Painting", "Veo 3.1, 6 s"
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_cloudspend_month ON CloudSpend (month);
  CREATE TABLE IF NOT EXISTS CloudSetting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// Before there were two pots: every entry so far was Cloud Fish, and the one limit was its limit.
if (!(db.prepare('PRAGMA table_info(CloudSpend)').all() as { name: string }[]).some((c) => c.name === 'pot')) {
  db.exec("ALTER TABLE CloudSpend ADD COLUMN pot TEXT NOT NULL DEFAULT 'chat'");
}
db.exec("UPDATE OR IGNORE CloudSetting SET key = 'limit_usd_chat' WHERE key = 'monthly_limit_usd'");

/** Every limit message starts with this, so other code can pass it on to the person as it is. */
export const LIMIT_MESSAGE_START = 'Monthly cloud limit';

const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const dollars = (usd: number) => `$${usd.toFixed(2)}`;

export function monthlyLimit(pot: CloudPot): number {
  const row = db.prepare('SELECT value FROM CloudSetting WHERE key = ?').get(`limit_usd_${pot}`) as { value: string } | undefined;
  return Math.max(0, row ? Number(row.value) : DEFAULT_MONTHLY_LIMITS[pot]);
}

export function setMonthlyLimit(pot: CloudPot, usd: number): void {
  if (!Number.isFinite(usd) || usd < 0) throw new Error('The limit must be 0 or more dollars.');
  db.prepare('INSERT INTO CloudSetting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(`limit_usd_${pot}`, String(Math.round(usd * 100) / 100));
}

export function spentThisMonth(pot: CloudPot): number {
  const row = db.prepare('SELECT COALESCE(SUM(usd), 0) AS total FROM CloudSpend WHERE month = ? AND pot = ?').get(monthKey(), pot) as { total: number };
  return row.total;
}

/** How much of this month has gone, from 0 (the 1st, midnight) to 1 (the very end). */
function monthGone(now = new Date()): number {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  return (now.getTime() - start) / (end - start);
}

/** "December 1", the day the tallies start again. */
function resetDay(): string {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
}

/**
 * Why a job costing `usd` from this pot can't run right now, or null when it can. With no cost
 * given, just checks whether the limit has already been reached.
 */
export function limitProblem(pot: CloudPot, usd = 0): string | null {
  const name = POT_NAMES[pot];
  const spent = spentThisMonth(pot);
  const limit = monthlyLimit(pot);
  if (limit === 0) {
    return `${LIMIT_MESSAGE_START} for ${name} is $0, so they’re switched off. Raise the limit to use them. Local models still work.`;
  }
  const over = usd > 0 ? spent + usd > limit + 1e-9 : spent >= limit;
  if (!over) return null;
  if (usd > 0 && spent < limit) {
    // The price rounded up and what's left rounded down, so it never reads "$0.14; $0.14 left".
    const left = Math.floor(Math.max(0, limit - spent) * 100) / 100;
    const price = Math.ceil(usd * 100) / 100;
    return `${LIMIT_MESSAGE_START} for ${name} doesn’t have room for this (${dollars(price)}; ${dollars(left)} of ${dollars(limit)} left). ` +
      'Try a shorter or cheaper one, pick a local model, or raise the limit.';
  }
  return `${LIMIT_MESSAGE_START} for ${name} is used up (${dollars(spent)} of ${dollars(limit)}). It switches back on ${resetDay()}, ` +
    'or raise the limit. Local models still work.';
}

/** Room left for a little more than the share of the month that has gone (10% of the limit to spare). */
const PACE_SPARE = 0.1;

/** True while this pot's spending is in step with the month, so Auto may choose it. */
export function onPace(pot: CloudPot): boolean {
  if (limitProblem(pot)) return false;
  return spentThisMonth(pot) <= monthlyLimit(pot) * Math.min(1, monthGone() + PACE_SPARE);
}

/** Set aside a job's cost before it starts. Throws the limit message if it doesn't fit. Returns the entry's id. */
export function reserve(pot: CloudPot, usd: number, what: string): number {
  const problem = limitProblem(pot, usd);
  if (problem) throw new Error(problem);
  return Number(db.prepare('INSERT INTO CloudSpend (month, usd, what, pot) VALUES (?, ?, ?, ?)').run(monthKey(), usd, what, pot).lastInsertRowid);
}

/** Give a reservation back (the job never reached the cloud). */
export function release(id: number): void {
  db.prepare('DELETE FROM CloudSpend WHERE id = ?').run(id);
}

/** Write down a cost after the fact (Cloud Fish replies). Never refused: the work is already done. */
export function record(pot: CloudPot, usd: number, what: string): void {
  db.prepare('INSERT INTO CloudSpend (month, usd, what, pot) VALUES (?, ?, ?, ?)').run(monthKey(), Math.max(0, usd), what, pot);
}

const cents = (usd: number) => Math.round(usd * 100) / 100;

export function spendingSummary() {
  const month = monthKey();
  const pots = Object.fromEntries(
    POTS.map((pot) => {
      const spent = spentThisMonth(pot);
      const limit = monthlyLimit(pot);
      return [pot, { name: POT_NAMES[pot], spentUsd: cents(spent), limitUsd: limit, leftUsd: cents(Math.max(0, limit - spent)), onPace: onPace(pot) }];
    }),
  ) as Record<CloudPot, { name: string; spentUsd: number; limitUsd: number; leftUsd: number; onPace: boolean }>;
  const recent = db
    .prepare('SELECT pot, usd, what, created_at AS at FROM CloudSpend WHERE month = ? ORDER BY id DESC LIMIT 20')
    .all(month) as { pot: CloudPot; usd: number; what: string; at: string }[];
  return { month, resets: resetDay(), monthGone: cents(monthGone()), pots, recent };
}

export const isCloudPot = (value: unknown): value is CloudPot => POTS.includes(value as CloudPot);
