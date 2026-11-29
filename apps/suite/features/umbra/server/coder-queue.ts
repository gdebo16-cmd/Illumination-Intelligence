// features/umbra/server/coder-queue.ts — what happens around a Coder Flicker's run:
//   - Coder settings per Flicker (Test-first mode),
//   - a checkpoint at the start of a run and an automatic rollback at the end when the run made
//     the typecheck worse and didn't commit (old versions kept in .umbra/rollback/<runId>/),
//   - one push at the end of the run (a one-line summary), unless an approval push is waiting,
//   - the Checklist queue: after each run that committed, the next item is sent on its own; it
//     stops (and pushes) when an item fails twice, an approval is needed, the cap is reached, or
//     everything is done. One run at a time per Flicker (the chat queue in runs.ts).

import 'server-only';
import db from '@/core/db/db';
import type { AgentStep } from './types';
import { pendingApprovalForRun } from './prod-control';
import { notifyRunEnd } from './push';
import { committedSince, makeCheckpoint, repoTypecheck, rollbackTo, type Checkpoint } from './repo-map';

export const QUEUE_MARK = '[Checklist queue]';
const DEFAULT_MAX_ITEMS = 12;
const ALREADY_DONE = 'ITEM ALREADY DONE';

/** "docs/CHECKLIST.md T0 only" or "T1 only" means exactly that item, then the queue is done. */
export function singleItemOf(checklist: string): string | null {
  const m = /\b(T\d+)\s+only\b/i.exec(checklist);
  return m ? m[1].toUpperCase() : null;
}

export function itemAlreadyDone(reply: string): boolean {
  return /\bITEM ALREADY DONE\b/.test(reply);
}


let ready = false;
function setup(): void {
  if (ready) return;
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraCoderSettings (bot_id TEXT PRIMARY KEY, test_first INTEGER NOT NULL DEFAULT 0, updatedAt TEXT NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraCoderQueue (
    bot_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    checklist TEXT NOT NULL,
    workspace TEXT,
    status TEXT NOT NULL,
    done_items INTEGER NOT NULL DEFAULT 0,
    fails INTEGER NOT NULL DEFAULT 0,
    max_items INTEGER NOT NULL DEFAULT 12,
    note TEXT,
    updatedAt TEXT NOT NULL
  )`);
  ready = true;
}

// ------------------------------------------------------------------ settings

export function testFirstOn(botId: string): boolean {
  setup();
  const row = db.prepare('SELECT test_first FROM UmbraCoderSettings WHERE bot_id = ?').get(botId) as { test_first: number } | undefined;
  return Boolean(row?.test_first);
}

export function setTestFirst(botId: string, on: boolean): void {
  setup();
  db.prepare(
    'INSERT INTO UmbraCoderSettings (bot_id, test_first, updatedAt) VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET test_first = excluded.test_first, updatedAt = excluded.updatedAt',
  ).run(botId, on ? 1 : 0, new Date().toISOString());
}

export const TEST_FIRST_PROMPT =
  'Test-first mode is on: for each item, first write or adjust a test that captures it, run it with host_tests and confirm it fails, then implement until it passes.';

// ------------------------------------------------------------------ queue

export type QueueStatus = 'running' | 'blocked' | 'stopped' | 'done';
export interface CoderQueue { checklist: string; workspace: string | null; status: QueueStatus; doneItems: number; fails: number; maxItems: number; note: string | null; updatedAt: string }

export function getQueue(botId: string): CoderQueue | null {
  setup();
  const row = db.prepare('SELECT checklist, workspace, status, done_items, fails, max_items, note, updatedAt FROM UmbraCoderQueue WHERE bot_id = ?').get(botId) as
    | { checklist: string; workspace: string | null; status: QueueStatus; done_items: number; fails: number; max_items: number; note: string | null; updatedAt: string }
    | undefined;
  return row ? { checklist: row.checklist, workspace: row.workspace, status: row.status, doneItems: row.done_items, fails: row.fails, maxItems: row.max_items, note: row.note, updatedAt: row.updatedAt } : null;
}

export function setQueue(botId: string, fields: Partial<{ status: QueueStatus; done_items: number; fails: number; note: string | null }>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  db.prepare(`UPDATE UmbraCoderQueue SET ${keys.map((k) => `${k} = ?`).join(', ')}, updatedAt = ? WHERE bot_id = ?`).run(
    ...keys.map((k) => (fields as Record<string, string | number | null>)[k]), new Date().toISOString(), botId,
  );
}

/** The message that asks for the next item. */
export function queueMessage(checklist: string, workspace: string | null): string {
  const item = singleItemOf(checklist);
  const where = workspace ? ` in ${workspace}` : '';
  const already =
    `If this item's Done-when is already met, verify each criterion explicitly (read the code, run the tests), write a short note, mark it done in .umbra/PROJECT.md, and reply with exactly: ${ALREADY_DONE} \u2014 do not commit only memory files (.umbra/). `;
  const rules =
    'finish it with typecheck and tests passing, commit it with host_git (stage only the files you changed for this item; never git add -A; never stage .umbra/), update .umbra/PROJECT.md (mark it done), then stop and report. ';
  if (item) {
    return (
      `${QUEUE_MARK} Work through only ${item} from ${checklist}${where}. Do not start any other item. ` +
      rules + already
    );
  }
  return (
    `${QUEUE_MARK} Work through ${checklist}${where}. Take the next unfinished item only: ` +
    rules + already +
    'If every item is already done, reply with exactly: ALL ITEMS DONE'
  );
}

/** Start (or restart) the queue. Returns the first message to send. */
export function startQueue(userId: string, botId: string, checklist: string, workspace: string | null, maxItems = DEFAULT_MAX_ITEMS): string {
  setup();
  const max = Math.max(1, Math.min(50, Math.floor(maxItems) || DEFAULT_MAX_ITEMS));
  db.prepare(
    `INSERT INTO UmbraCoderQueue (bot_id, user_id, checklist, workspace, status, done_items, fails, max_items, note, updatedAt)
     VALUES (?, ?, ?, ?, 'running', 0, 0, ?, NULL, ?)
     ON CONFLICT(bot_id) DO UPDATE SET user_id = excluded.user_id, checklist = excluded.checklist, workspace = excluded.workspace,
       status = 'running', done_items = 0, fails = 0, max_items = excluded.max_items, note = NULL, updatedAt = excluded.updatedAt`,
  ).run(botId, userId, checklist, workspace, max, new Date().toISOString());
  return queueMessage(checklist, workspace);
}

export function stopQueue(botId: string): void {
  setup();
  setQueue(botId, { status: 'stopped', note: 'Stopped by you.' });
  // Take effect immediately: drop any follow-on checklist messages that have not started yet.
  try {
    db.prepare('DELETE FROM UmbraChatQueue WHERE bot_id = ? AND message LIKE ?').run(botId, `${QUEUE_MARK}%`);
  } catch { /* table may not exist yet on a brand-new db */ }
}

// ------------------------------------------------------------------ checkpoint / rollback

const checkpoints = new Map<string, { cp: Checkpoint; errors: Promise<{ count: number; sigs: Set<string> } | null> }>();

/** An error without its line/column, so moved code doesn't look like a new error. */
const errSig = (e: string) => e.replace(/\(\d+,\d+\)/, '');

/** At the start of a (new, not resumed) Coder run in a workspace: remember the repo and its typecheck. */
export function startCheckpoint(runId: string, root: string | undefined): void {
  if (!root) return;
  try {
    const cp = makeCheckpoint(root);
    if (!cp) return;
    const errors = repoTypecheck(root).then((r) => (r.ran && !r.timedOut ? { count: r.count, sigs: new Set(r.errors.map(errSig)) } : null)).catch(() => null);
    checkpoints.set(runId, { cp, errors });
  } catch {}
}

/**
 * At the end of a Coder run: if it didn't commit and the typecheck got worse, put the touched files
 * back. Returns a note to add to the reply ('' when nothing was done).
 */
export async function rollbackIfWorse(runId: string): Promise<string> {
  const entry = checkpoints.get(runId);
  if (!entry) return '';
  checkpoints.delete(runId);
  try {
    const before = await entry.errors;
    if (before === null || committedSince(entry.cp)) return '';
    const now = await repoTypecheck(entry.cp.root);
    // Worse = more errors, or an error that wasn't there before (the count alone can drop when tsc stops at the first failing project).
    if (!now.ran || now.timedOut || (now.count <= before.count && !now.errors.some((e) => !before.sigs.has(errSig(e))))) return '';
    const files = rollbackTo(entry.cp, runId);
    if (!files.length) return '';
    const shown = files.slice(0, 8).join(', ') + (files.length > 8 ? ` and ${files.length - 8} more` : '');
    return (
      `\n\n_(Umbra rolled back ${files.length} file${files.length === 1 ? '' : 's'} (${shown}): typecheck errors went from ${before.count} to ${now.count} and nothing was committed. ` +
      `Your changed versions are kept in .umbra/rollback/${runId}/.)_`
    );
  } catch {
    return '';
  }
}

// ------------------------------------------------------------------ end of run

const basename = (p: string) => p.replace(/[…]+$/, '').split(/[\\/]/).pop() || p;

function committed(steps: AgentStep[]): boolean {
  return steps.some((s) => s.tool === 'host_git' && /^git commit\b/i.test(s.label ?? '') && s.status === 'done' && !/refused|fail|error|exit [1-9]/i.test(s.summary ?? ''));
}

function approvalBlocked(steps: AgentStep[]): boolean {
  return steps.some((s) => s.approval && (s.approval.status === 'denied' || s.approval.status === 'expired'));
}

/** "Changed 3 files (a.ts, b.ts), committed. Tests: full suite: passed. Next: …" */
export function runSummary(steps: AgentStep[], reply: string, continueReason?: string): string {
  const files = new Set<string>();
  for (const s of steps) {
    if ((s.tool === 'host_write' || s.tool === 'host_edit') && s.status === 'done') {
      const m = /^(?:Writing|Editing)\s+(.+)$/.exec(s.label ?? '');
      if (m) files.add(basename(m[1]));
    }
  }
  const tests = [...steps].reverse().find((s) => s.tool === 'host_tests' || (s.tool === 'host_run' && /\btest/i.test(s.label ?? '')));
  const next = continueReason || /(?:^|\n)\s*(?:\*\*)?next(?:\*\*)?\s*[:\-–]\s*(.+)/i.exec(reply)?.[1]?.replace(/[*_`]/g, '').trim();
  const parts = [
    files.size ? `Changed ${files.size} file${files.size === 1 ? '' : 's'} (${[...files].slice(0, 3).join(', ')}${files.size > 3 ? ', …' : ''})${committed(steps) ? ', committed' : ''}.` : committed(steps) ? 'Committed.' : 'No file changes.',
    tests ? `Tests: ${tests.summary ?? tests.status}.` : '',
    next ? `Next: ${next}` : '',
  ];
  return parts.filter(Boolean).join(' ');
}

/**
 * After a Coder run ended (done or failed): the one push for it, and the Checklist queue's next step.
 * `send` queues a message for this Flicker (it starts when the Flicker is free).
 */
export function coderAfterRun(r: {
  userId: string;
  botId: string;
  botName: string;
  runId: string;
  request: string;
  reply: string;
  steps: AgentStep[];
  failed: boolean;
  continueReason?: string;
  send: (message: string, workspace: string | null) => void;
}): void {
  try {
    setup();
    const q = getQueue(r.botId);
    const queueRun = q?.status === 'running' && r.request.startsWith(QUEUE_MARK);
    const waiting = pendingApprovalForRun(r.runId);
    if (queueRun && q) {
      const stop = (status: QueueStatus, note: string, title: string) => {
        setQueue(r.botId, { status, note });
        if (!waiting) notifyRunEnd(r.userId, r.botId, title, `${note} ${runSummary(r.steps, r.reply)}`, status === 'blocked' ? 'approval' : undefined);
      };
      const sendNext = () => {
        // Re-read so a stop during this run takes effect right away (no follow-on run).
        const latest = getQueue(r.botId);
        if (!latest || latest.status !== 'running') return;
        r.send(queueMessage(latest.checklist, latest.workspace), latest.workspace);
      };
      if (waiting || approvalBlocked(r.steps)) return stop('blocked', 'Waiting for your approval.', `${r.botName}: checklist paused`);
      if (/\bALL ITEMS DONE\b/.test(r.reply)) return stop('done', `All items done (${q.doneItems} committed).`, `${r.botName}: checklist done`);
      const already = itemAlreadyDone(r.reply);
      if (!r.failed && (committed(r.steps) || already)) {
        const doneItems = q.doneItems + 1;
        const single = singleItemOf(q.checklist);
        if (single) {
          setQueue(r.botId, { done_items: doneItems, fails: 0 });
          return stop('done', `Finished ${single} (single-item queue).`, `${r.botName}: checklist done`);
        }
        if (doneItems >= q.maxItems) {
          setQueue(r.botId, { done_items: doneItems, fails: 0 });
          return stop('stopped', `Reached the cap of ${q.maxItems} items.`, `${r.botName}: checklist paused`);
        }
        setQueue(r.botId, { done_items: doneItems, fails: 0, note: null });
        sendNext();
        return;
      }
      const fails = q.fails + 1;
      if (fails >= 2) {
        setQueue(r.botId, { fails });
        return stop('blocked', 'An item failed twice without a commit.', `${r.botName}: checklist stuck`);
      }
      setQueue(r.botId, { fails, note: 'Retrying the item once.' });
      sendNext();
      return;
    }
    if (waiting) return;
    const title = r.failed ? `${r.botName} stopped with an error` : r.continueReason ? `${r.botName} wants to keep going` : `${r.botName} finished`;
    notifyRunEnd(r.userId, r.botId, title, runSummary(r.steps, r.reply, r.continueReason), r.continueReason ? 'continue' : undefined);
  } catch {
    // Never let the end-of-run extras break the run.
  }
}