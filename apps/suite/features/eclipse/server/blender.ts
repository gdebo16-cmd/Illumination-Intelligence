// features/eclipse/server/blender.ts — running Blender (without its window) for Eclipse's edits and exports.
//
// Blender has a Python side that can do anything its menus can. The app writes a small "job" file
// (what to load, what to do, where to save), starts
//     blender.exe --background --factory-startup --python figure_tools.py -- <job file>
// and reads the answer Blender leaves next to the result. figure_tools.py (in features/eclipse/server/blender/)
// does the actual work.
//
// Where Blender is: BLENDER_PATH in apps/suite/.env if set, otherwise the newest
// "C:\Program Files\Blender Foundation\Blender X.Y\blender.exe".
//
// Blender runs on the processor, not the graphics card, so it doesn't wait in the GPU queue. Jobs
// still go one at a time (a print file of a big figure can use a few GB of memory).

import 'server-only';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = path.join(process.cwd(), 'features', 'eclipse', 'server', 'blender', 'figure_tools.py');
const TIMEOUT_MINUTES = 15;

export type BlenderTask = 'edit' | 'stl' | 'obj' | 'fbx' | 'usdz';

export interface BlenderJob {
  /** The figure to start from (.glb). */
  input: string;
  /** Where to save the result. */
  output: string;
  task: BlenderTask;
  /** Edits (and, for 'stl', print settings): see figure_tools.py. */
  options: Record<string, unknown>;
}

export interface BlenderResult {
  ok: true;
  bytes: number;
  trianglesBefore: number;
  trianglesAfter: number;
  /** Width, depth, height (metres for figures, millimetres for print files). */
  size: [number, number, number];
  blender: string;
}

/** Version folders like "Blender 4.5" or "Blender 5.0", newest first. */
const byVersion = (a: string, b: string) => {
  const v = (s: string) => (s.match(/\d+(\.\d+)*/)?.[0] ?? '0').split('.').map(Number);
  const [x, y] = [v(a), v(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

let found: string | null | undefined;

/** Where blender.exe is, or null when it isn't installed where we look. */
export function findBlender(): string | null {
  if (found !== undefined && (found === null || fs.existsSync(found))) return found;
  const fromEnv = process.env.BLENDER_PATH?.trim();
  if (fromEnv && fs.existsSync(fromEnv)) return (found = fromEnv);

  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files']
    .filter(Boolean)
    .map((p) => path.join(p!, 'Blender Foundation'));
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs.readdirSync(root).filter((d) => /^Blender/i.test(d)).sort(byVersion);
    for (const dir of versions) {
      const exe = path.join(root, dir, 'blender.exe');
      if (fs.existsSync(exe)) return (found = exe);
    }
  }
  return (found = null);
}

export const BLENDER_MISSING =
  'Blender isn’t installed where Eclipse looks (C:\\Program Files\\Blender Foundation). Install it there, or set BLENDER_PATH in apps/suite/.env.';

// One Blender at a time: each job waits for the one before it.
let line: Promise<unknown> = Promise.resolve();

function runOnce(job: BlenderJob): Promise<BlenderResult> {
  const blender = findBlender();
  if (!blender) return Promise.reject(new Error(BLENDER_MISSING));

  fs.mkdirSync(path.dirname(job.output), { recursive: true });
  const jobFile = `${job.output}.job.json`;
  const resultFile = `${job.output}.result.json`;
  fs.rmSync(resultFile, { force: true });
  fs.writeFileSync(jobFile, JSON.stringify(job));

  return new Promise<BlenderResult>((resolve, reject) => {
    execFile(
      blender,
      ['--background', '--factory-startup', '--python-exit-code', '1', '--python', SCRIPT, '--', jobFile],
      { timeout: TIMEOUT_MINUTES * 60_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let answer: ({ ok: boolean; error?: string } & Partial<BlenderResult>) | null = null;
        try {
          answer = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
        } catch {
          // no answer file: Blender crashed or was stopped before writing it
        }
        fs.rmSync(jobFile, { force: true });
        fs.rmSync(resultFile, { force: true });

        if (answer?.ok && fs.existsSync(job.output)) return resolve(answer as BlenderResult);
        if (answer?.error) return reject(new Error(`Blender: ${answer.error}`));
        if (err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
          return reject(new Error(`Blender took longer than ${TIMEOUT_MINUTES} minutes and was stopped.`));
        }
        const tail = `${stderr}\n${stdout}`.trim().split('\n').slice(-6).join('\n');
        console.error('Eclipse: Blender failed', err, tail);
        reject(new Error(`Blender stopped with an error.${tail ? ` Last lines:\n${tail}` : ''}`));
      },
    );
  });
}

/** Run a Blender function after any job already in the queue (Eclipse edits and Flicker scripts share this). */
export function enqueueBlender<T>(work: () => Promise<T>): Promise<T> {
  const mine = line.then(work);
  line = mine.catch(() => undefined);
  return mine;
}

/** Run one Blender job after any that are already running. */
export function runBlender(job: BlenderJob): Promise<BlenderResult> {
  return enqueueBlender(() => runOnce(job));
}
