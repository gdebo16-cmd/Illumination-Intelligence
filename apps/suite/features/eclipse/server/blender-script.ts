// features/eclipse/server/blender-script.ts — run a Python script in Blender without its window.
//
// Shares the one-at-a-time queue in features/eclipse/server/blender.ts so Eclipse edits and Flicker
// scripts never start two Blenders at once. Scripts live in tools/blender/scripts/.

import 'server-only';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BLENDER_MISSING, enqueueBlender, findBlender } from './blender';

const SCRIPT_DIR = path.resolve(process.cwd(), '..', '..', 'tools', 'blender', 'scripts');

export const BLENDER_SCRIPT_NAMES = [
  'import_cleanup',
  'new_primitive',
  'mesh_edit',
  'sculpt',
  'paint',
  'uv_unwrap',
  'bake_normals',
  'export_glb',
  'render_preview',
] as const;

export type BlenderScriptName = (typeof BLENDER_SCRIPT_NAMES)[number];

export const isBlenderScriptName = (name: unknown): name is BlenderScriptName =>
  typeof name === 'string' && (BLENDER_SCRIPT_NAMES as readonly string[]).includes(name);

export function blenderScriptPath(name: BlenderScriptName): string {
  return path.join(SCRIPT_DIR, `${name}.py`);
}

export const BLENDER_SCRIPT_DIR = SCRIPT_DIR;

export interface BlenderScriptJob {
  input?: string;
  output?: string;
  preview?: string;
  result?: string;
  options?: Record<string, unknown>;
}

export interface BlenderScriptResult {
  ok: true;
  info: Record<string, unknown>;
  files: string[];
  log: string;
  blender: string;
}

const DEFAULT_MINUTES = 10;

/** Run one library (or custom) script after any Blender job already in the queue. */
export function runBlenderScript(
  scriptPath: string,
  job: BlenderScriptJob,
  timeoutMinutes = DEFAULT_MINUTES,
): Promise<BlenderScriptResult> {
  return enqueueBlender(() => runOnce(scriptPath, job, timeoutMinutes));
}

function runOnce(scriptPath: string, job: BlenderScriptJob, timeoutMinutes: number): Promise<BlenderScriptResult> {
  const blender = findBlender();
  if (!blender) return Promise.reject(new Error(BLENDER_MISSING));
  if (!fs.existsSync(scriptPath)) return Promise.reject(new Error(`Blender script missing: ${scriptPath}`));

  const output = String(job.output ?? job.preview ?? '');
  if (!output) return Promise.reject(new Error('Blender job needs an output or preview path.'));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const jobFile = `${output}.job.json`;
  const resultFile = String(job.result ?? `${output}.result.json`);
  fs.rmSync(resultFile, { force: true });
  const payload = { ...job, result: resultFile };
  fs.writeFileSync(jobFile, JSON.stringify(payload));

  return new Promise<BlenderScriptResult>((resolve, reject) => {
    execFile(
      blender,
      ['--background', '--factory-startup', '--python-exit-code', '1', '--python', scriptPath, '--', jobFile],
      { timeout: timeoutMinutes * 60_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        let answer: { ok?: boolean; error?: string; files?: string[] } | null = null;
        try {
          answer = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as { ok?: boolean; error?: string; files?: string[] };
        } catch {
          // no answer file: Blender crashed or was stopped before writing it
        }
        fs.rmSync(jobFile, { force: true });
        const log = `${stderr}\n${stdout}`.trim();
        if (answer?.ok) {
          const files = (answer.files ?? [job.output, job.preview]).filter((p): p is string => !!p && fs.existsSync(p));
          return resolve({
            ok: true,
            info: answer as Record<string, unknown>,
            files,
            log,
            blender,
          });
        }
        if (answer?.error) return reject(new Error(`Blender: ${answer.error}`));
        if (err && (err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
          return reject(new Error(`Blender took longer than ${timeoutMinutes} minutes and was stopped.`));
        }
        const tail = log.split('\n').slice(-8).join('\n');
        console.error('Umbra: Blender script failed', err, tail);
        reject(new Error(`Blender stopped with an error.${tail ? ` Last lines:\n${tail}` : ''}`));
      },
    );
  });
}
