// core/suite/rebuild.ts - the "Rebuild the live app" button.
//
// Does exactly what typing `suite rebuild` in the top folder does (tools/suite/suite.ps1): builds
// the new version beside the running one, switches to it, and switches back if it doesn't come up.
// A failed build changes nothing. This file only starts that and reports how it is going, so the
// rebuild can be done from a phone.
//
// It works from the dev copy (port 3001) and from the live app. When the live app runs it, the
// rebuild restarts the very server that started it, so the script is launched outside this
// server's process tree and the page simply asks again until the app answers.

import 'server-only';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const APP_DIR = process.cwd();
const SCRIPT = path.join(/* turbopackIgnore: true */ APP_DIR, '..', '..', 'tools', 'suite', 'rebuild-logged.ps1');
const LOG = path.join(/* turbopackIgnore: true */ APP_DIR, 'data', 'suite-rebuild.log');
const STATE = path.join(/* turbopackIgnore: true */ APP_DIR, 'data', 'suite-rebuild.json');
const LIVE_POINTER = path.join(/* turbopackIgnore: true */ APP_DIR, 'data', 'live-build.txt');
/** A build takes a few minutes. One "running" for longer than this is taken to have died. */
const STALE_MS = 25 * 60_000;

export interface RebuildStatus {
  /** never: no rebuild has been started from the app. */
  status: 'never' | 'running' | 'done' | 'failed';
  startedAt: string | null;
  updatedAt: string | null;
  /** Which build folder the live app runs from (.next-a or .next-b). */
  liveBuild: string;
  /** The last lines the rebuild printed. */
  log: string[];
  /** Is this page being served by the dev copy or the live app? */
  servedBy: 'dev' | 'live';
}

const read = (file: string) => {
  try {
    return fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
};

export function rebuildStatus(): RebuildStatus {
  let state: { status?: string; startedAt?: string; updatedAt?: string } = {};
  try {
    state = JSON.parse(read(STATE) || '{}');
  } catch {
    // half-written: treat as nothing yet
  }
  let status: RebuildStatus['status'] = state.status === 'running' || state.status === 'done' || state.status === 'failed' ? state.status : 'never';
  if (status === 'running' && state.startedAt && Date.now() - Date.parse(state.startedAt) > STALE_MS) status = 'failed';
  return {
    status,
    startedAt: state.startedAt ?? null,
    updatedAt: state.updatedAt ?? null,
    liveBuild: read(LIVE_POINTER).trim() || '.next',
    log: read(LOG).split(/\r?\n/).filter((line) => line.trim()).slice(-40),
    servedBy: process.env.NODE_ENV === 'production' ? 'live' : 'dev',
  };
}

// This server's own Next.js and npm settings would confuse the build (above all NODE_ENV, which
// is "development" on the dev copy).
function scriptEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(__NEXT|NEXT_RUNTIME$|NEXT_PHASE$|NEXT_DEPLOYMENT_ID$|TURBOPACK|npm_|NODE_OPTIONS$|NODE_ENV$|PORT$|SUITE_DIST_DIR$)/i.test(key)) continue;
    env[key] = value;
  }
  return env as NodeJS.ProcessEnv;
}

/** Start a rebuild. Throws a message for the person when it can't. */
export function startRebuild(): RebuildStatus {
  if (process.platform !== 'win32') throw new Error('The rebuild only works on the Windows PC that runs the live app.');
  if (!fs.existsSync(/* turbopackIgnore: true */ SCRIPT)) throw new Error('The rebuild script (tools/suite/rebuild-logged.ps1) is missing.');
  if (rebuildStatus().status === 'running') throw new Error('A rebuild is already going. Give it a few minutes.');
  const now = new Date().toISOString();
  fs.writeFileSync(/* turbopackIgnore: true */ LOG, 'Starting...\n');
  fs.writeFileSync(/* turbopackIgnore: true */ STATE, JSON.stringify({ status: 'running', exitCode: 0, startedAt: now, updatedAt: now }));
  // Started through `cmd /c start`, as in features/umbra/server/prod-control.ts: PowerShell needs
  // a console of its own, outside this server's job, or it dies when the rebuild restarts the app.
  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT, '-Log', LOG, '-State', STATE];
  const line = 'start "" /min powershell.exe ' + psArgs.map((a) => (a.startsWith('-') ? a : `"${a}"`)).join(' ');
  const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
    cwd: APP_DIR, detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, env: scriptEnv(),
  });
  child.on('error', (err) => {
    const at = new Date().toISOString();
    fs.writeFileSync(/* turbopackIgnore: true */ STATE, JSON.stringify({ status: 'failed', exitCode: 1, startedAt: now, updatedAt: at }));
    fs.appendFileSync(/* turbopackIgnore: true */ LOG, `The rebuild couldn't start: ${err.message}\n`);
  });
  child.unref();
  return rebuildStatus();
}
