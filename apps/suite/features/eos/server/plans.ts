// features/eos/server/plans.ts - Eos's saved plans.
//
// One row per plan: its name and the plan itself as text (JSON; the shape is in features/eos/config.ts).
// Every plan passes cleanPlan() on its way in, so what is stored is always well formed. Each plan
// belongs to one profile. Eos reports these to the asset index through features/eos/plugin.ts.

import 'server-only';
import crypto from 'node:crypto';
import db from '@/core/db/db';
import { cleanPlan, emptyPlan, LIMITS, type PlanData } from '../config';

export interface EosPlan {
  id: string;
  name: string;
  createdAt: string;
  /** When it was last changed. */
  updatedAt: string;
}

export interface EosPlanFull extends EosPlan {
  data: PlanData;
}

// A plan at every limit is well under this. It stops a runaway save filling the database.
const MAX_BYTES = 1_000_000;

// The table is made the first time it is needed, not when this file loads (`next build` loads every
// route in many workers at once; the same reason as features/halo/server/animations.ts).
const g = globalThis as unknown as { eosPlansReady?: boolean };
function ready(): void {
  if (g.eosPlansReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS EosPlan (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      data TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eos_plan_user ON EosPlan (user_id, updatedAt);
  `);
  g.eosPlansReady = true;
}

const COLUMNS = 'id, name, createdAt, updatedAt';
const title = (name: unknown) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, LIMITS.name) : '');

/** Start a new plan, with the regions every plan starts with. */
export function createPlan(userId: string, name?: unknown): EosPlanFull {
  ready();
  const data = emptyPlan();
  const now = new Date().toISOString();
  const plan: EosPlanFull = { id: crypto.randomUUID(), name: title(name) || 'Untitled plan', createdAt: now, updatedAt: now, data };
  db.prepare('INSERT INTO EosPlan (id, user_id, name, data, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(plan.id, userId, plan.name, JSON.stringify(data), now, now);
  return plan;
}

/** A profile's plans, the one changed last first. */
export function listPlans(userId: string, limit = 100): EosPlan[] {
  ready();
  return db.prepare(`SELECT ${COLUMNS} FROM EosPlan WHERE user_id = ? ORDER BY updatedAt DESC LIMIT ?`).all(userId, limit) as unknown as EosPlan[];
}

/** One plan with everything in it, only if it belongs to this profile. */
export function getPlan(userId: string, id: string): EosPlanFull | null {
  ready();
  const row = db.prepare(`SELECT ${COLUMNS}, data FROM EosPlan WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as (EosPlan & { data: string }) | undefined;
  if (!row) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(row.data);
  } catch {
    // Unreadable text is treated as an empty plan, not as an error the person can do nothing about.
  }
  return { ...row, data: cleanPlan(parsed) };
}

/** Store a changed plan: its name, what is in it, or both. Null when there is no such plan. */
export function savePlan(userId: string, id: string, change: { name?: unknown; data?: unknown }): EosPlan | null {
  ready();
  const current = getPlan(userId, id);
  if (!current) return null;
  const name = change.name === undefined ? current.name : title(change.name) || current.name;
  const data = JSON.stringify(change.data === undefined ? current.data : cleanPlan(change.data));
  if (data.length > MAX_BYTES) throw new Error('That plan is too big to save.');
  const updatedAt = new Date().toISOString();
  db.prepare('UPDATE EosPlan SET name = ?, data = ?, updatedAt = ? WHERE id = ? AND user_id = ?').run(name, data, updatedAt, id, userId);
  return { id, name, createdAt: current.createdAt, updatedAt };
}

/** Give a plan a new name. False when there is no such plan. */
export function renamePlan(userId: string, id: string, name: string): boolean {
  ready();
  const next = title(name);
  return next ? db.prepare('UPDATE EosPlan SET name = ? WHERE id = ? AND user_id = ?').run(next, id, userId).changes > 0 : false;
}

export function deletePlan(userId: string, id: string): boolean {
  ready();
  return db.prepare('DELETE FROM EosPlan WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
