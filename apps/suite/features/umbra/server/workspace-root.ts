// features/umbra/server/workspace-root.ts — optional project folder a Coder Flicker's host_ tools must stay inside.
// Set from a chat "workspace" field, or derived from the first absolute project path in the instruction.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();

/** Turn a user-given path into an existing folder, or null if it isn't one. */
export function resolveWorkspaceRoot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim().replace(/^["']|["']$/g, '');
  if (!text) return null;
  try {
    const full = path.resolve(text.replace(/^~(?=$|[\\/])/, HOME));
    if (!fs.existsSync(/* turbopackIgnore: true */ full)) return null;
    const stat = fs.statSync(/* turbopackIgnore: true */ full);
    return path.resolve(stat.isDirectory() ? full : path.dirname(full));
  } catch {
    return null;
  }
}

/** Windows or UNC absolute paths mentioned in text, left to right. */
export function absolutePathsIn(text: string): string[] {
  const found: string[] = [];
  const re = /(?:^|[\s"'`([<{,;:])((?:[A-Za-z]:[\\/]|\\\\)[^\s"'`)\]>},;]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const p = m[1].replace(/[.,;:]+$/, '');
    if (p.length >= 3) found.push(p);
  }
  return found;
}

/**
 * The folder this chat should stay in: an explicit path if it exists, otherwise the first
 * absolute project path in the instruction (a file path becomes its folder).
 */
export function deriveWorkspaceRoot(instruction: string, explicit?: unknown): string | undefined {
  const given = resolveWorkspaceRoot(explicit);
  if (given) return given;
  for (const raw of absolutePathsIn(instruction ?? '')) {
    const dir = resolveWorkspaceRoot(raw);
    if (dir) return dir;
  }
  return undefined;
}

/** Whether `target` is the workspace folder or a path inside it. */
export function isInsideWorkspace(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
const PROJECT_MEMORY_MAX = 6000;
const CREATE_PROJECT_MEMORY =
  '## Project memory\n\n' +
  'There is no .umbra/PROJECT.md in this workspace yet. Create it early with host_write at .umbra/PROJECT.md. Include: ' +
  'layout (key folders), how to run typecheck/tests, project rules, current task status (done / in progress / next), and known pitfalls. ' +
  'Read it on later turns instead of re-exploring. At the end of each turn, update it with progress and lessons, and keep it concise.';

/**
 * For a Coder run: the workspace's .umbra/PROJECT.md (capped), or instructions to create one.
 * Empty when there is no workspace folder.
 */
export function projectMemorySection(workspaceRoot?: string): string {
  if (!workspaceRoot) return '';
  const file = path.join(workspaceRoot, '.umbra', 'PROJECT.md');
  try {
    if (!fs.existsSync(/* turbopackIgnore: true */ file) || !fs.statSync(/* turbopackIgnore: true */ file).isFile()) {
      return CREATE_PROJECT_MEMORY;
    }
    let text = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8').replace(/\s+$/, '');
    if (!text.trim()) return CREATE_PROJECT_MEMORY;
    let note = '';
    if (text.length > PROJECT_MEMORY_MAX) {
      text = text.slice(0, PROJECT_MEMORY_MAX).replace(/\s+\S*$/, '');
      note = '\n\n_(Project memory was truncated to 6,000 characters. Keep .umbra/PROJECT.md concise.)_';
    }
    return `## Project memory\n\n${text}${note}`;
  } catch {
    return CREATE_PROJECT_MEMORY;
  }
}