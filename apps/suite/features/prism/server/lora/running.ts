// features/prism/server/lora/running.ts — is a LoRA job (captioning or training) running on this computer?
//
// Kept small and free of other imports because features/prism/server/comfy.ts asks it before every picture:
// while a job runs it owns the graphics card, and a picture would run both out of memory.

import fs from 'node:fs';
import path from 'node:path';
import { LORA_ROOT } from './paths.ts';

export interface JobState {
  kind: 'caption' | 'train';
  status: 'running' | 'done' | 'failed' | 'cancelled' | 'dead';
  pid: number;
  startedAt: string;
  endedAt?: string;
  /** The run's name inside AI Toolkit (also its output folder). */
  name?: string;
  steps?: number;
  rank?: number;
  allowDownload?: boolean;
  cancelled?: boolean;
  /** What happened, in plain words (the reason for a failure, or what was done). */
  message?: string;
  /** For a finished training: the file copied into ComfyUI and how Prism lists it. */
  result?: { file: string; style: string };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export const jobFile = (id: string) => path.join(LORA_ROOT, id, 'job.json');

export function readJobFile(id: string): JobState | null {
  try {
    return JSON.parse(fs.readFileSync(jobFile(id), 'utf8')) as JobState;
  } catch {
    return null;
  }
}

/** The project whose job is running right now, or null. */
export function runningLoraJob(): { project: string; kind: JobState['kind'] } | null {
  let names: string[] = [];
  try {
    names = fs.readdirSync(LORA_ROOT);
  } catch {
    return null;
  }
  for (const project of names) {
    const job = readJobFile(project);
    if (job?.status === 'running' && isAlive(job.pid)) return { project, kind: job.kind };
  }
  return null;
}