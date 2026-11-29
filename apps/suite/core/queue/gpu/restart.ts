// core/queue/gpu/restart.ts — closing and starting a ComfyUI on THIS PC without touching its window.
//
// Two uses:
//   - restartLocalComfy(): the main ComfyUI (this PC's worker in core/queue/gpu-workers.ts) is stuck
//     on a job that will not stop, or has lost the graphics card. It is closed and started again.
//     Flickers reach it as the restart_comfyui tool (features/umbra/server/tools.ts).
//   - Prism's second ComfyUI (features/prism/server/comfy.ts) uses closeProgramOnPort and startComfy
//     the same way.
// Only a ComfyUI on this PC can be restarted: the other PC's has to be restarted there.
//
// Where the main ComfyUI lives: COMFY_DIR in apps/suite/.env, or the folder below.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_WORKER } from '../gpu-workers.ts';
import { forgetWorker } from './health.ts';

const COMFY_DIR = process.env.COMFY_DIR ?? 'C:\\Users\\gdebo\\AI\\ComfyUI_windows_portable';

/** 'ok' when it answers; 'broken' when it is running but answers with an error; 'off' when nothing is there. */
export const comfyState = (url: string): Promise<'ok' | 'broken' | 'off'> =>
  fetch(`${url}/system_stats`, { signal: AbortSignal.timeout(2_000) }).then(
    (res) => (res.ok ? 'ok' : 'broken'),
    () => 'off',
  );

/** Close whichever program is listening on a port of this PC. */
export function closeProgramOnPort(port: string): Promise<void> {
  if (!/^\d+$/.test(port)) return Promise.resolve();
  return new Promise((resolve) => {
    const script = `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve());
    child.on('exit', () => resolve());
  });
}

/**
 * Start the ComfyUI in a folder on a port, on its own (it keeps running after this server stops),
 * and wait until it answers. What it prints goes to `logName` in that folder. Throws when the folder
 * has no ComfyUI, or it has not answered after three minutes.
 */
export async function startComfy(dir: string, port: string, logName: string): Promise<void> {
  const python = path.join(dir, 'python_embeded', 'python.exe');
  if (!fs.existsSync(python)) throw new Error(`There is no ComfyUI in ${dir}.`);
  const log = fs.openSync(path.join(dir, logName), 'a');
  // Started through a go-between, not directly. Windows remembers which program started which, and
  // `suite rebuild` stops the app "and everything it started" (taskkill /T in tools/suite/common.ps1).
  // A ComfyUI started directly by the app was therefore closed by the next rebuild, and Prism then
  // showed its models as not downloaded (seen 2026-11-29). The go-between is a tiny node program
  // that starts ComfyUI and ends at once, so ComfyUI's recorded starter no longer exists and a
  // rebuild leaves it alone. ("detached" by itself does not do this; tried both.)
  const args = ['-s', 'ComfyUI\\main.py', '--windows-standalone-build', '--disable-auto-launch', '--port', port];
  const goBetween = `require('child_process').spawn(${JSON.stringify(python)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(dir)}, detached: true, stdio: ['ignore', 1, 2], windowsHide: true }).unref()`;
  const child = spawn(process.execPath, ['-e', goBetween], { cwd: dir, detached: true, stdio: ['ignore', log, log], windowsHide: true });
  child.on('error', (err) => console.warn(`ComfyUI (port ${port}) wouldn’t start: ${err.message}`));
  child.unref();
  fs.closeSync(log); // ComfyUI has its own hold on the log now
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 90; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    if ((await comfyState(url)) === 'ok') return;
  }
  throw new Error(`ComfyUI (port ${port}) didn’t start within 3 minutes. Look at ${logName} in ${dir}, or start it by hand.`);
}

// One restart at a time: a second request joins the one already under way.
let restarting: Promise<number> | null = null;

/**
 * Close this PC's main ComfyUI and start it again. Whatever it was making is lost. Hands back how many
 * seconds it took to answer again. Afterwards it has no window of its own: it runs out of sight, and
 * writes what it would have printed to lumen-start.log in its folder.
 */
export function restartLocalComfy(): Promise<number> {
  restarting ??= (async () => {
    const started = Date.now();
    const address = new URL(LOCAL_WORKER.url);
    if (!['127.0.0.1', 'localhost'].includes(address.hostname)) throw new Error('This PC’s ComfyUI isn’t on this PC, so it can’t be restarted from here.');
    const port = address.port || '8188';
    console.warn(`Restarting ComfyUI on port ${port}.`);
    await closeProgramOnPort(port);
    // A moment for Windows to let go of the port and the graphics card.
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    await startComfy(COMFY_DIR, port, 'lumen-start.log');
    forgetWorker(LOCAL_WORKER.id); // ask it afresh which model files and boxes it has
    return Math.round((Date.now() - started) / 1000);
  })().finally(() => {
    restarting = null;
  });
  return restarting;
}
