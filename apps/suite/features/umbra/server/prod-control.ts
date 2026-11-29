// features/umbra/server/prod-control.ts — "Prod control": a Flicker can ask to update and restart the live app
// (port 3000) on this PC, and nothing happens until you approve it in the chat.
//
// How it works:
//   - restart_prod makes a request (table UmbraApproval) and the chat shows it as a card with
//     Approve and Deny buttons. The tool waits for your answer (up to APPROVAL_MS).
//   - Approve (POST /api/umbra/approvals/<id>) starts scripts/prod-restart.ps1, which runs a FIXED
//     sequence. The Flicker can't pass in any commands or arguments:
//       1. git pull --ff-only illumen main in the repo (stops if it would touch uncommitted work;
//          nothing is ever stashed, reset or forced),
//       2. npm run build in apps/suite,
//       3. only if the build passed: stop the supervisor's "npm run start" (the cmd whose command
//          line has suite-prod.log). The IlluminationSuite supervisor starts prod again on the new
//          build. The dev server on port 3001 and the supervisor itself are never touched.
//   - Restarting prod stops the server this tool runs on, so the script first relaunches itself
//     outside the server's process tree, and writes how far it got to data/prod-restart.json.
//   - When the server is back, the Flicker's run picks up again (features/umbra/server/runs.ts), is told what
//     happened, and can confirm with prod_status.

import 'server-only';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import db from '@/core/db/db';
import { notifyApproval } from './push';
import type { ApprovalKind, ApprovalStatus, ApprovalView, ToolContext, ToolDef, ToolResult } from './types';

const APP_DIR = process.cwd();
const RESULT_FILE = path.join(/* turbopackIgnore: true */ APP_DIR, 'data', 'prod-restart.json');
const SCRIPT = path.join(/* turbopackIgnore: true */ APP_DIR, 'scripts', 'prod-restart.ps1');
const PROD_URL = 'http://127.0.0.1:3000';
/** How long a restart request waits for your answer. */
const APPROVAL_MS = 10 * 60_000;
/** How long the tool follows an approved restart before saying "still going". */
const FOLLOW_MS = 30 * 60_000;
/** A restart whose progress file hasn't moved in this long is treated as over. */
const STUCK_MS = 25 * 60_000;
const POLL_MS = 2_000;

type RestartStatus = 'queued' | 'starting' | 'pulling' | 'building' | 'restarting' | 'done' | 'failed';

/** What scripts/prod-restart.ps1 writes to data/prod-restart.json as it goes. */
export interface RestartResult {
  id: string;
  status: RestartStatus;
  stage?: string;
  message?: string;
  pull?: string;
  build?: string;
  oldPid?: number | null;
  newPid?: number | null;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
}

const DETAIL = [
  'Get the latest main from GitHub (git pull --ff-only illumen main). If that would touch your uncommitted changes it stops; nothing is stashed or reset.',
  'Build the app (npm run build). If the build fails, the live app keeps running as it is.',
  'Only if the build passes: restart the live app on port 3000. It is down for about half a minute, then this chat carries on.',
];

// ------------------------------------------------------------------ requests

let tableReady = false;
function ready(): void {
  if (tableReady) return;
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraApproval (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    run_id TEXT,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT,
    createdAt TEXT NOT NULL,
    decidedAt TEXT
  )`);
  // Requests other than the restart (Cursor agents) keep their card text and progress here, as JSON.
  const columns = db.prepare('PRAGMA table_info(UmbraApproval)').all() as { name: string }[];
  if (!columns.some((col) => col.name === 'info')) db.exec('ALTER TABLE UmbraApproval ADD COLUMN info TEXT');
  tableReady = true;
}

interface ApprovalRow {
  id: string;
  user_id: string;
  bot_id: string;
  kind: string;
  status: ApprovalStatus;
  note: string | null;
  info: string | null;
  createdAt: string;
}

/** What a request other than the restart shows on its card, and how it went after approval. */
interface ApprovalInfo {
  title: string;
  detail: string[];
  outcome?: ApprovalView['outcome'];
  progress?: string;
}

function infoOf(row: ApprovalRow): ApprovalInfo {
  try {
    const info = JSON.parse(row.info ?? '') as ApprovalInfo;
    if (info && typeof info.title === 'string' && Array.isArray(info.detail)) return info;
  } catch {}
  return { title: 'Approve this?', detail: [] };
}

const isExpired = (row: ApprovalRow) => row.status === 'pending' && Date.now() - Date.parse(row.createdAt) > APPROVAL_MS;

function readResult(): RestartResult | null {
  try {
    const text = fs.readFileSync(/* turbopackIgnore: true */ RESULT_FILE, 'utf8').replace(/^\uFEFF/, '');
    const data = JSON.parse(text) as RestartResult;
    return data && typeof data.id === 'string' ? data : null;
  } catch {
    return null;
  }
}

function writeResult(result: RestartResult): void {
  fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(RESULT_FILE), { recursive: true });
  fs.writeFileSync(/* turbopackIgnore: true */ RESULT_FILE, JSON.stringify(result, null, 2), 'utf8');
}

/** True while a restart is still going (its progress file moved recently and it hasn't ended). */
function restartRunning(): boolean {
  const r = readResult();
  if (!r || r.status === 'done' || r.status === 'failed') return false;
  const at = Date.parse(r.updatedAt ?? r.startedAt ?? '');
  return Number.isFinite(at) && Date.now() - at < STUCK_MS;
}

function progressText(r: RestartResult): string {
  switch (r.status) {
    case 'queued':
    case 'starting':
      return 'Starting…';
    case 'pulling':
      return 'Getting the latest main…';
    case 'building':
      return 'Building…';
    case 'restarting':
      return 'Restarting prod…';
    case 'done':
      return r.message || 'Prod is back up on the new build.';
    case 'failed':
      return `Stopped: ${r.message || 'something went wrong.'}`;
  }
}

function toView(row: ApprovalRow): ApprovalView {
  const status: ApprovalStatus = isExpired(row) ? 'expired' : row.status;
  if (row.kind !== 'restart_prod') {
    const info = infoOf(row);
    const other: ApprovalView = { id: row.id, kind: row.kind as ApprovalKind, title: info.title, detail: info.detail, status };
    if (row.note) other.note = row.note;
    if (status === 'approved') {
      if (info.progress) other.progress = info.progress;
      if (info.outcome) other.outcome = info.outcome;
    }
    return other;
  }
  const view: ApprovalView = { id: row.id, kind: 'restart_prod', title: 'Restart prod?', detail: DETAIL, status };
  if (row.note) view.note = row.note;
  if (status === 'approved') {
    const r = readResult();
    if (r?.id === row.id) {
      view.progress = progressText(r);
      view.outcome = r.status === 'done' ? 'done' : r.status === 'failed' ? 'failed' : 'running';
    }
  }
  return view;
}

function getRow(id: string, userId?: string): ApprovalRow | undefined {
  ready();
  return (userId
    ? db.prepare('SELECT id, user_id, bot_id, kind, status, note, info, createdAt FROM UmbraApproval WHERE id = ? AND user_id = ?').get(id, userId)
    : db.prepare('SELECT id, user_id, bot_id, kind, status, note, info, createdAt FROM UmbraApproval WHERE id = ?').get(id)) as ApprovalRow | undefined;
}

function setStatus(id: string, status: ApprovalStatus, note: string | null): void {
  db.prepare('UPDATE UmbraApproval SET status = ?, note = ?, decidedAt = ? WHERE id = ?').run(status, note, new Date().toISOString(), id);
}

/** Whether this run still has an unanswered approval (so a "continue" push shouldn't also fire). */
export function pendingApprovalForRun(runId: string): boolean {
  if (!runId) return false;
  ready();
  return Boolean(db.prepare("SELECT 1 AS n FROM UmbraApproval WHERE run_id = ? AND status = 'pending' LIMIT 1").get(runId));
}

/** The current state of requests shown in a chat, so a reloaded chat shows the answer instead of the buttons. */
export function approvalStatuses(ids: string[]): Map<string, ApprovalView> {
  const map = new Map<string, ApprovalView>();
  if (ids.length === 0) return map;
  ready();
  const rows = db
    .prepare(`SELECT id, user_id, bot_id, kind, status, note, info, createdAt FROM UmbraApproval WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as unknown as ApprovalRow[];
  for (const row of rows) map.set(row.id, toView(row));
  return map;
}

// Environment for the restart script: this server's own Next.js and npm settings would confuse
// the build, and the script doesn't need the GitHub token (git on this PC has its own login).
function scriptEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(__NEXT|NEXT_RUNTIME$|NEXT_PHASE$|NEXT_DEPLOYMENT_ID$|TURBOPACK|npm_|NODE_OPTIONS$|GITHUB_TOKEN$|PORT$)/i.test(key)) continue;
    env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

/** Start the fixed pull → build → restart sequence for an approved request. */
function launchRestart(id: string): void {
  if (process.platform !== 'win32') throw new Error('Prod control only works on the Windows PC that runs the live app.');
  if (!fs.existsSync(/* turbopackIgnore: true */ SCRIPT)) throw new Error('The restart script (apps/suite/scripts/prod-restart.ps1) is missing.');
  const now = new Date().toISOString();
  writeResult({ id, status: 'queued', message: 'Starting in a few seconds.', startedAt: now, updatedAt: now, finishedAt: null });
  // PowerShell is started through `cmd /c start`, not spawned directly. Two Windows traps:
  //   - `detached: true` means DETACHED_PROCESS (no console), and Windows PowerShell 5.1 then
  //     exits with code 0 without running a line of the script: the card sat at "queued" forever.
  //   - Without `detached`, Node puts the child in a kill-on-close job object, so the script would
  //     die the moment it stopped prod (this server) in step 3.
  // `start` gives PowerShell its own console outside the job. Every value is quoted for cmd; the
  // id is a UUID and the paths are the app's own, so there are no quotes inside them.
  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT, '-Id', id, '-Suite', APP_DIR, '-Result', RESULT_FILE];
  const line = 'start "" /min powershell.exe ' + psArgs.map((a) => (a.startsWith('-') ? a : `"${a}"`)).join(' ');
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
    cwd: APP_DIR, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
    env: scriptEnv() as NodeJS.ProcessEnv,
  });
  child.on('error', (err) => {
    const at = new Date().toISOString();
    writeResult({ id, status: 'failed', stage: 'start', message: `The restart script couldn't start: ${err.message}`, startedAt: now, updatedAt: at, finishedAt: at });
  });
  child.unref();
}

/** Approve or deny a request. Only the profile it was made for can answer it, and only once. */
export function decideApproval(userId: string, id: string, approve: boolean): ApprovalView | null {
  const row = getRow(id, userId);
  if (!row) return null;
  if (row.status === 'pending') {
    if (isExpired(row)) {
      setStatus(row.id, 'expired', null);
    } else if (!approve) {
      setStatus(row.id, 'denied', null);
    } else if (row.kind !== 'restart_prod') {
      // Cursor agents: the Flicker's tool is waiting for this and does the work itself.
      setStatus(row.id, 'approved', null);
    } else if (restartRunning()) {
      setStatus(row.id, 'failed', 'Another restart is already running.');
    } else {
      try {
        launchRestart(row.id);
        setStatus(row.id, 'approved', null);
      } catch (err) {
        setStatus(row.id, 'failed', (err as Error).message);
      }
    }
  }
  return toView(getRow(id, userId)!);
}

// ------------------------------------------------------------------ requests for other tools
// Cursor agents (features/umbra/server/cursor-agents.ts) use the same table, card and Approve / Deny route.
// Approving one only marks it approved: the tool that asked is waiting for that and does the work.

/** Make a request the chat shows as a card with Approve and Deny. An older unanswered one of the same kind from this Flicker is withdrawn. */
export function requestApproval(ctx: ToolContext, kind: Exclude<ApprovalKind, 'restart_prod'>, title: string, detail: string[]): ApprovalView {
  ready();
  const now = new Date().toISOString();
  db.prepare("UPDATE UmbraApproval SET status = 'expired', decidedAt = ? WHERE bot_id = ? AND kind = ? AND status = 'pending'").run(now, ctx.botId, kind);
  const id = crypto.randomUUID();
  const info: ApprovalInfo = { title, detail };
  db.prepare("INSERT INTO UmbraApproval (id, user_id, bot_id, run_id, kind, status, info, createdAt) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)").run(
    id, ctx.userId, ctx.botId, ctx.runId ?? null, kind, JSON.stringify(info), now,
  );
  notifyApproval(ctx.userId, ctx.botId, id, title, detail);
  return toView(getRow(id)!);
}

/** The request as it stands now (an unanswered one past its time is marked expired). */
export function currentApproval(id: string): ApprovalView | null {
  const row = getRow(id);
  if (!row) return null;
  if (isExpired(row)) setStatus(id, 'expired', null);
  return toView(getRow(id)!);
}

/** After approval: record how the work is going, so a reloaded chat shows it too. */
export function setApprovalOutcome(id: string, outcome: NonNullable<ApprovalView['outcome']>, progress: string): ApprovalView | null {
  const row = getRow(id);
  if (!row || row.kind === 'restart_prod') return null;
  const info: ApprovalInfo = { ...infoOf(row), outcome, progress };
  db.prepare('UPDATE UmbraApproval SET info = ? WHERE id = ?').run(JSON.stringify(info), id);
  return toView(getRow(id)!);
}

// ------------------------------------------------------------------ the tools

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function resultText(r: RestartResult): string {
  const parts = [`Status: ${r.status}${r.stage ? ` (step: ${r.stage})` : ''}`, r.message ? `Message: ${r.message}` : ''];
  if (r.startedAt) parts.push(`Started: ${r.startedAt}`);
  if (r.finishedAt) parts.push(`Finished: ${r.finishedAt}`);
  if (r.oldPid) parts.push(`Old prod process: ${r.oldPid}${r.newPid ? `, new: ${r.newPid}` : ''}`);
  if (r.pull) parts.push(`git pull output (end):\n${r.pull}`);
  if (r.build) parts.push(`Build output (end):\n${r.build}`);
  return parts.filter(Boolean).join('\n');
}

async function probeProd(): Promise<string> {
  try {
    const res = await fetch(`${PROD_URL}/`, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    return res.status === 200 ? 'up (GET / answered 200)' : `answering, but GET / gave ${res.status}`;
  } catch {
    return 'not answering on port 3000 right now';
  }
}

const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

const restartProd: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'restart_prod',
      description:
        'Ask the user to approve updating and restarting the live app (prod, port 3000) on their PC. Only use this when they asked for a prod restart or deploy. ' +
        'Takes no arguments: after they tap Approve in the chat, a fixed sequence runs: git pull of main, npm run build, and only if the build passes, a restart of prod. ' +
        'Nothing runs if they deny it or don\'t answer within 10 minutes. The restart stops the server you run on, so this chat is picked back up afterwards; then check how it went with prod_status. ' +
        'It does not merge pull requests.',
      parameters: params({}, []),
    },
  },
  label: () => 'Asking to restart prod',
  run: async (_a, ctx): Promise<ToolResult> => {
    ready();
    if (process.platform !== 'win32') throw new Error('Prod control only works on the Windows PC that runs the live app.');
    if (restartRunning()) throw new Error('A prod restart is already in progress. Check on it with prod_status.');
    // One open request per Flicker: an older unanswered one is withdrawn.
    db.prepare("UPDATE UmbraApproval SET status = 'expired', decidedAt = ? WHERE bot_id = ? AND kind = 'restart_prod' AND status = 'pending'").run(new Date().toISOString(), ctx.botId);
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO UmbraApproval (id, user_id, bot_id, run_id, kind, status, createdAt) VALUES (?, ?, ?, ?, 'restart_prod', 'pending', ?)").run(
      id, ctx.userId, ctx.botId, ctx.runId ?? null, new Date().toISOString(),
    );
    notifyApproval(ctx.userId, ctx.botId, id, 'Restart the live app?', ['Update and restart the live app (prod) on the Raider']);

    let view = toView(getRow(id)!);
    ctx.progress?.({ summary: 'Waiting for your OK', approval: view });
    let shown = JSON.stringify(view);
    let approvedAt = 0;
    for (;;) {
      await sleep(POLL_MS);
      const row = getRow(id);
      if (!row) throw new Error('The restart request went missing.');
      if (isExpired(row)) setStatus(id, 'expired', null);
      view = toView(getRow(id)!);
      const key = JSON.stringify(view);
      if (key !== shown) {
        shown = key;
        ctx.progress?.({ summary: view.progress ?? (view.status === 'pending' ? 'Waiting for your OK' : view.status), approval: view });
      }
      if (view.status === 'pending') continue;
      if (view.status === 'expired') {
        return { output: 'The user didn\'t answer the restart request within 10 minutes, so nothing ran. Prod was not touched.', summary: 'No answer, so nothing ran', approval: view };
      }
      if (view.status === 'denied') {
        return { output: 'The user denied the restart. Nothing ran; prod was not touched.', summary: 'You said no, so nothing ran', approval: view };
      }
      if (view.status === 'failed') {
        return { output: `The restart was approved but couldn't start: ${view.note ?? 'unknown reason'}. Prod was not touched.`, summary: 'Couldn\'t start the restart', approval: view };
      }
      // Approved: follow the script until it finishes (or until this server is stopped by it).
      approvedAt ||= Date.now();
      const r = readResult();
      if (r?.id === id && (r.status === 'done' || r.status === 'failed')) {
        return {
          output: `${r.status === 'done' ? 'The prod restart finished.' : 'The prod restart stopped before the end.'}\n${resultText(r)}`,
          summary: progressText(r),
          approval: view,
        };
      }
      if (Date.now() - approvedAt > FOLLOW_MS) {
        return { output: 'The restart is still going after 30 minutes. Check on it with prod_status.', summary: 'Still going', approval: view };
      }
    }
  },
};

const prodStatus: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'prod_status',
      description: 'Check the live app (prod, port 3000): whether it answers, and how the last restart_prod went (each step, with the end of the git pull and build output).',
      parameters: params({}, []),
    },
  },
  label: () => 'Checking prod',
  run: async (): Promise<ToolResult> => {
    const up = await probeProd();
    const r = readResult();
    const last = r ? `Last restart:\n${resultText(r)}` : 'No restart has been run with restart_prod yet.';
    return { output: `Prod: ${up}\n${last}`, summary: up.startsWith('up') ? 'Prod is up' : 'Prod isn\'t answering' };
  },
};

export const PROD_TOOLS: ToolDef[] = [restartProd, prodStatus];

/** For a run picked back up after a restart that cut off restart_prod (features/umbra/server/runs.ts). */
export function restartResumeNote(): string {
  const r = readResult();
  const head = 'restart_prod was cut off because the server it ran on was restarted (expected when the restart went ahead). ';
  if (!r) return `${head}No restart result was recorded. Call prod_status to check prod before telling the user anything.`;
  return (
    `${head}Last restart result: ${r.status}${r.message ? `: ${r.message}` : ''}${r.updatedAt ? ` (as of ${r.updatedAt})` : ''}. ` +
    'Call prod_status to confirm prod is back up, then tell the user how it went. Don\'t ask for another restart unless they want one.'
  );
}
