// features/umbra/server/aider-engine.ts - the Coder queue's Aider engine (what worked for T1, built in):
//   1. Umbra plans: primary-80b reads the checklist item, its Done-when, the .umbra/PROJECT.md lessons,
//      the repo map and the files it picks, and writes an exact step plan (files, exports, checks, tests).
//      If the plan hits the token cap it is asked once more, shorter.
//   2. Aider builds: the plan becomes Aider's message (80B as architect AND editor; editor-whole, or editor-diff
//      when a planned file is over 6 KB; only the plan's FILES may change, anything else is reverted;
//      temperature 0, --auto-test with a typecheck+test script that logs each typecheck with a timestamp).
//      Child process with a log, inside the item's 45-minute timebox.
//   3. Umbra gates: the item is done only when base..HEAD changes packages/, typecheck and tests pass,
//      no new `as any`, the new tests aren't no-ops (heuristic + a short 80B review against Done-when),
//      committed within 45 minutes and at most 3 failed typechecks in any 15 minutes. Otherwise FAIL + notes.
// The key reaches Aider only through its environment (OPENAI_API_KEY); it is never logged or written.

import 'server-only';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AIDER_EXE, AIDER_TIMEBOX_MIN } from '@/features/umbra/config/umbra';
import { coderChat } from './coder-model';
import { getQueue, setQueue, singleItemOf } from './coder-queue';
import { notifyRunEnd } from './push';
import { repoTypecheck, runTests } from './repo-map';

const MODEL = 'primary-80b';
const PLAN_TOKENS = 3000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TC_FAILS = 3;
const FILE_CAP = 14_000;      // characters of one file shown to the planner
const FILES_CAP = 40_000;     // all files shown to the planner
const BIG_FILE_BYTES = 6000;    // larger planned files get diff-style edits
const BIG_DELETE_LINES = 50;
const BIG_DELETE_SHARE = 0.3;
const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;

interface Item { id: string; title: string; doneWhen: string; line: string; checklistFile: string }
export interface GateVerdict { name: string; pass: boolean; note: string }
export interface ItemScore { item: string; pass: boolean; verdicts: GateVerdict[]; runDir: string; minutes: number; commits: number; diffStat: string }

const running = new Map<string, { child: ChildProcess | null; stopped: boolean }>();

const stamp = () => new Date().toISOString();
const git = (root: string, args: string[]) => {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
};

/** Is an Aider run going for this Flicker? */
export function aiderBusy(botId: string): boolean {
  return running.has(botId);
}

/** Stop the Aider run now (kills Aider and its children). */
export function stopAider(botId: string): void {
  const r = running.get(botId);
  if (!r) return;
  r.stopped = true;
  killTree(r.child);
}

function killTree(child: ChildProcess | null): void {
  try {
    if (child?.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  } catch {}
}

// ------------------------------------------------------------------ checklist

function checklistPath(root: string, checklist: string): string {
  const named = /([\w./\\-]+\.md)\b/i.exec(checklist)?.[1];
  return path.join(root, named ?? path.join('docs', 'CHECKLIST.md'));
}

/** The item to work on: the named one ("T2 only"), else the first unticked T item. */
export function findItem(root: string, checklist: string, skip: string[] = []): Item | null {
  const file = checklistPath(root, checklist);
  let text = '';
  try {
    text = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8');
  } catch {
    return null;
  }
  const want = singleItemOf(checklist);
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*-\s*\[( |x)\]\s*\*\*(T\d+)\*\*\s*(.+)$/i.exec(line);
    if (!m) continue;
    if (want ? m[2].toUpperCase() !== want : m[1].toLowerCase() === 'x' || skip.includes(m[2].toUpperCase())) continue;
    const [title, doneWhen = ''] = m[3].split(/\s+[\u2014-]\s+Done when:\s*/i);
    return { id: m[2].toUpperCase(), title: title.trim(), doneWhen: doneWhen.trim(), line: line.trim(), checklistFile: path.relative(root, file).replace(/\\/g, '/') };
  }
  return null;
}

function lessonsOf(root: string): string {
  try {
    const doc = fs.readFileSync(/* turbopackIgnore: true */ path.join(root, '.umbra', 'PROJECT.md'), 'utf8');
    const i = doc.search(/^##\s+Lessons/im);
    return (i >= 0 ? doc.slice(i) : doc).slice(0, 4000).trim();
  } catch {
    return '';
  }
}

const inRepo = (root: string, rel: string) => {
  const clean = rel.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!clean || clean.includes('..') || path.isAbsolute(clean) || clean.startsWith('.umbra/') || clean.startsWith('.git/')) return null;
  return clean;
};

// ------------------------------------------------------------------ repo map, off the server's main loop

// The map is built in a child node process (git ls-files + each source file's exports), so a big
// repo never freezes the app while a run starts. Plain JS, no imports from the app.
const MAP_SCRIPT = String.raw`
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
const SRC = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const SKIP = /(^|\/)(node_modules|dist|build|out|coverage|target|\.git|\.next[^\/]*|\.turbo|\.vite|\.umbra|vendor)\//i;
const EXP = /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
const STAR = /^export\s+\*\s+from\s+['"]([^'"]+)['"]/gm;
let files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true }).split(/\r?\n/).filter(Boolean);
files = files.filter((f) => SRC.test(f) && !SKIP.test(f) && !/\.min\.js$/i.test(f));
const rank = (f) => (f.startsWith('packages/') ? 0 : /^apps\/[^\/]+\/src\//.test(f) ? 1 : 2);
files.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
let out = '## Repo map (source files and their exports)\n';
for (const f of files) {
  let text = '';
  try { const st = fs.statSync(path.join(root, f)); if (st.size > 400000) continue; text = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
  const names = [];
  for (const m of text.matchAll(EXP)) names.push(m[1]);
  for (const m of text.matchAll(STAR)) names.push('* from ' + m[1]);
  const line = '- ' + f + (names.length ? ': ' + names.slice(0, 8).join(', ') + (names.length > 8 ? ', ...' : '') : '') + '\n';
  if (out.length + line.length > 12000) { out += '- ... (map cut at the size cap)\n'; break; }
  out += line;
}
process.stdout.write(out);
`;

function repoMapOffThread(root: string, log: (s: string) => void): Promise<string> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let out = '';
    // The script goes in a file (a long -e argument with quotes is fragile on Windows).
    const script = path.join(os.tmpdir(), 'umbra-repo-map.cjs');
    try { fs.writeFileSync(script, MAP_SCRIPT, 'utf8'); } catch {}
    const child = spawn(process.execPath, [script, root], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => killTree(child), 180_000);
    child.stdout?.on('data', (d) => { if (out.length < 30_000) out += String(d); });
    const done = () => {
      clearTimeout(timer);
      log(`repo map: ${out.length} chars in ${((Date.now() - t0) / 1000).toFixed(1)}s (child process)`);
      resolve(out.trim());
    };
    child.on('close', done);
    child.on('error', done);
  });
}

// ------------------------------------------------------------------ 1. Umbra plans

const PLANNER_RULES = [
  'You are Umbra\u2019s planner for a coding run. A builder (Aider) will carry out your plan exactly, step by step.',
  'The builder can only create or edit text files; it cannot draw images or download anything.',
  'Rules for the plan: name every file to edit or create (repo-relative paths), every export to add with its exact signature, every check, and every test case with its exact assertions.',
  'Tests must exercise the real package code (import it) and assert real behavior from the Done-when. No placeholder tests, no assertions that can never fail, no `as any`.',
  'Follow the project lessons. Keep the change as small as the Done-when allows.',
].join('\n');

async function ask(system: string, user: string, maxTokens: number, retryShort: boolean): Promise<{ text: string; capped: boolean; retried: boolean }> {
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  const first = await coderChat(MODEL, messages, [], maxTokens, { temperature: 0 });
  if (first.done_reason !== 'length' || !retryShort) return { text: first.message.content.trim(), capped: first.done_reason === 'length', retried: false };
  const again = await coderChat(
    MODEL,
    [...messages, { role: 'assistant', content: first.message.content.slice(0, 2000) }, { role: 'user', content: 'That ran past the length limit. Write the final plan again from the start, once, with no corrections or second drafts, in under 900 words.' }],
    [],
    maxTokens,
    { temperature: 0 },
  );
  return { text: again.message.content.trim(), capped: again.done_reason === 'length', retried: true };
}

function parseFiles(text: string): { edit: string[]; read: string[] } {
  const json = /\{[\s\S]*\}/.exec(text)?.[0];
  try {
    const v = JSON.parse(json ?? '{}') as Record<string, unknown>;
    // Plain path strings, or { path } / { file } objects; directories (trailing slash) are not files.
    const list = (x: unknown): string[] =>
      (Array.isArray(x) ? x : [])
        .map((e) => (typeof e === 'string' ? e : e && typeof e === 'object' ? String((e as Record<string, unknown>).path ?? (e as Record<string, unknown>).file ?? '') : ''))
        .filter((f) => f && !/[\\/]$/.test(f));
    // Models also say "create" / "new" for files that don't exist yet.
    return { edit: [...list(v.edit), ...list(v.create), ...list(v.new), ...list(v.write)], read: list(v.read) };
  } catch {
    return { edit: [], read: [] };
  }
}

function showFiles(root: string, files: string[]): string {
  let total = 0;
  const parts: string[] = [];
  for (const f of files) {
    let body: string;
    try {
      body = fs.readFileSync(/* turbopackIgnore: true */ path.join(root, f), 'utf8');
    } catch {
      parts.push(`### ${f}\n(new file - does not exist yet)`);
      continue;
    }
    if (body.length > FILE_CAP) body = body.slice(0, FILE_CAP) + '\n... (cut)';
    if (total + body.length > FILES_CAP) {
      parts.push(`### ${f}\n(not shown: size cap)`);
      continue;
    }
    total += body.length;
    parts.push(`### ${f}\n\`\`\`\n${body}\n\`\`\``);
  }
  return parts.join('\n\n');
}

async function makePlan(root: string, item: Item, log: (s: string) => void, pickLog: string): Promise<{ plan: string; edit: string[]; read: string[]; capped: boolean; retried: boolean }> {
  const lessons = lessonsOf(root);
  const map = await repoMapOffThread(root, log);
  const scripts = (() => {
    try {
      return JSON.stringify((JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(root, 'package.json'), 'utf8')) as { scripts?: unknown }).scripts ?? {});
    } catch {
      return '{}';
    }
  })();
  const context = [
    `Checklist item ${item.id} (${item.checklistFile}): ${item.title}`,
    `Done when: ${item.doneWhen || '(not given)'}`,
    lessons ? `Project lessons (.umbra/PROJECT.md):\n${lessons}` : 'Project lessons: none recorded.',
    `package.json scripts: ${scripts}`,
    map,
  ].join('\n\n');

  log('planner: choosing files');
  const pick = await ask(
    PLANNER_RULES,
    `${context}\n\nWhich files must be edited or created for this item, and which existing files must be read for context (types, patterns, similar tests)? ` +
      'Answer with JSON only: {"edit": ["path", ...], "read": ["path", ...]}. At most 6 edit and 8 read paths, repo-relative.',
    800,
    false,
  );
  fs.appendFileSync(pickLog, `--- pick 1\n${pick.text}\n`);
  let files = parseFiles(pick.text);
  if (!files.edit.length) {
    // Once more, plainly: at least one file must change (new files count).
    const again = await ask(
      PLANNER_RULES,
      `${context}\n\nYour last answer named no file to edit. This item needs code changes. Answer with JSON only: ` +
        '{"edit": ["path", ...], "read": ["path", ...]}. "edit" must name at least one file to edit or create (new files are allowed, e.g. a new module and its test).',
      800,
      false,
    );
    fs.appendFileSync(pickLog, `--- pick 2\n${again.text}\n`);
    files = parseFiles(again.text);
    if (!files.read.length) files.read = parseFiles(pick.text).read;
  }
  const edit = [...new Set(files.edit.map((f) => inRepo(root, f)).filter((f): f is string => !!f))].slice(0, 6);
  const read = [...new Set(files.read.map((f) => inRepo(root, f)).filter((f): f is string => !!f && !edit.includes(f) && fs.existsSync(path.join(root, f))))].slice(0, 8);
  log(`planner: edit=${edit.join(', ') || '(none)'} read=${read.join(', ') || '(none)'}`);
  if (!edit.length) throw new Error('The planner did not name any file to edit.');

  log('planner: writing the step plan');
  const plan = await ask(
    PLANNER_RULES,
    `${context}\n\n## Files\n${showFiles(root, [...edit, ...read])}\n\n` +
      `Write the exact step plan for ${item.id}. Sections, in order:\n` +
      'FILES: one line per file to edit or create: the repo-relative path in backticks, "(create)" for a new file, and what changes in it. Only these files may change.\n' +
      'If any step deletes more than a few lines, or renames or removes an existing exported value or union member, say so in that step with the word REMOVE or RENAME and the name.\n' +
      'STEPS: numbered, one small concrete edit per step, with exact names, signatures and code where it matters.\n' +
      'TESTS: the test file(s), each test case and its exact assertions (they must fail if the feature is missing).\n' +
      'DONE-WHEN CHECKS: how each part of the Done-when is proven (which test, or which command).\n' +
      'Then stop. One draft only; no second versions or corrections.',
    PLAN_TOKENS,
    true,
  );
  if (!plan.text) throw new Error('The planner gave an empty plan.');
  log(`planner: plan ${plan.text.length} chars${plan.retried ? ' (retried after the token cap)' : ''}${plan.capped ? ' (still capped)' : ''}`);
  return { plan: plan.text, edit, read, capped: plan.capped, retried: plan.retried };
}

// ------------------------------------------------------------------ plan files (guardrail a)

const PATH_OK = /^[A-Za-z0-9_@][\w@.\-]*(?:\/[\w@.\-\[\]]+)*\.[A-Za-z0-9]{1,6}$/;

/** The FILES section of a plan (up to STEPS), or '' when there is none. */
function filesSection(plan: string): string {
  const m = /(^|\n)[#*\s]*FILES\b[^\n]*\n([\s\S]*?)(?=\n[#*\s]*(?:STEPS|TESTS|DONE-WHEN)\b)/i.exec(plan);
  return m ? m[2] : '';
}

/**
 * The files the plan says will change: real paths, or new paths whose top folder exists.
 * Junk (sentences, folders, paths outside the repo) is refused and reported.
 */
export function planFiles(root: string, plan: string): { files: string[]; refused: string[] } {
  const section = filesSection(plan);
  const found = new Set<string>();
  const refused: string[] = [];
  for (const m of section.matchAll(/`([^`\n]+)`/g)) {
    const raw = m[1].trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!/[\/.]/.test(raw) || !/\.[A-Za-z0-9]{1,6}$/.test(raw)) continue;   // a name or code, not a path
    const rel = inRepo(root, raw);
    if (!rel || !PATH_OK.test(rel) || /\s/.test(rel)) { refused.push(raw); continue; }
    const full = path.join(root, rel);
    const exists = fs.existsSync(full) && fs.statSync(full).isFile();
    const top = rel.split('/')[0];
    if (exists || (rel.includes('/') && fs.existsSync(path.join(root, top)))) found.add(rel);
    else refused.push(raw);
  }
  return { files: [...found].slice(0, 10), refused };
}

/** Put files changed outside the plan back the way they were at base, in one commit. */
function revertOutside(root: string, base: string, allowed: string[], log: (s: string) => void): string[] {
  const changed = git(root, ['diff', '--name-only', `${base}..HEAD`]).out.split(/\r?\n/).filter(Boolean);
  const outside = changed.filter((f) => !allowed.includes(f));
  if (!outside.length) return [];
  for (const f of outside) {
    const existed = git(root, ['cat-file', '-e', `${base}:${f}`]).ok;
    if (existed) {
      git(root, ['checkout', base, '--', f]);          // the base version, staged
    } else {
      git(root, ['rm', '-q', '--cached', '--', f]);    // a new file: unstage it and delete it
      try { fs.rmSync(path.join(root, f), { force: true }); } catch {}
    }
  }
  const c = git(root, ['commit', '-q', '-m', `Umbra: revert changes outside the plan (${outside.length} file${outside.length === 1 ? '' : 's'})`]);
  log(`guard: reverted ${outside.length} out-of-plan file(s): ${outside.join(', ')}${c.ok ? '' : ` (commit failed: ${c.err.slice(0, 120)})`}`);
  return outside;
}

/** New untracked files Aider left behind (not committed, not there at the start). */
function strayUntracked(root: string, before: Set<string>, allowed: string[]): string[] {
  const now = git(root, ['ls-files', '-o', '--exclude-standard']).out.split(/\r?\n/).filter(Boolean);
  return now.filter((f) => !before.has(f) && !allowed.includes(f) && !f.startsWith('.umbra/') && !f.startsWith('.aider'));
}

// ------------------------------------------------------------------ 2. Aider builds

function writeRunFiles(dir: string, base: string): { settings: string; metadata: string; check: string; checksLog: string } {
  const settings = path.join(dir, 'model-settings.yml');
  fs.writeFileSync(
    settings,
    [
      `- name: openai/${MODEL}`,
      '  edit_format: architect',
      '  use_repo_map: true',
      '  extra_params:',
      `    api_base: ${base}`,
      '    max_tokens: 6000',
      '    temperature: 0.0',
      '',
    ].join('\n'),
    'utf8',
  );
  const metadata = path.join(dir, 'model-metadata.json');
  fs.writeFileSync(
    metadata,
    JSON.stringify({ [`openai/${MODEL}`]: { max_input_tokens: 26000, max_tokens: 6000, max_output_tokens: 6000, input_cost_per_token: 0, output_cost_per_token: 0, litellm_provider: 'openai', mode: 'chat' } }, null, 2),
    'utf8',
  );
  const checksLog = path.join(dir, 'checks.log');
  const check = path.join(dir, 'check.mjs');
  fs.writeFileSync(
    check,
    [
      "import { spawnSync } from 'node:child_process';",
      "import fs from 'node:fs';",
      `const log = ${JSON.stringify(checksLog)};`,
      "const run = (s) => spawnSync('npm run ' + s, { shell: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });",
      "const tail = (r) => ((r.stdout || '') + (r.stderr || '')).slice(-6000);",
      "const tc = run('typecheck');",
      "fs.appendFileSync(log, new Date().toISOString() + ' typecheck ' + (tc.status === 0 ? 'PASS' : 'FAIL') + '\\n');",
      'if (tc.status !== 0) { process.stdout.write(tail(tc)); process.exit(1); }',
      "const t = run('test');",
      "fs.appendFileSync(log, new Date().toISOString() + ' tests ' + (t.status === 0 ? 'PASS' : 'FAIL') + '\\n');",
      'if (t.status !== 0) { process.stdout.write(tail(t)); process.exit(1); }',
      "process.stdout.write('typecheck and tests pass\\n');",
      '',
    ].join('\n'),
    'utf8',
  );
  return { settings, metadata, check, checksLog };
}

function runAider(botId: string, root: string, dir: string, message: string, edit: string[], read: string[], timeoutMs: number, log: (s: string) => void, editorFormat: 'editor-whole' | 'editor-diff'): Promise<{ code: number | null; timedOut: boolean; stopped: boolean }> {
  const raw = process.env.CODER_PRIMARY_URL?.trim().replace(/\/+$/, '');
  const key = process.env.CODER_API_KEY?.trim();
  if (!raw || !key) throw new Error('CODER_PRIMARY_URL and CODER_API_KEY must be set in apps/suite/.env.');
  if (!fs.existsSync(AIDER_EXE)) throw new Error(`Aider is not installed at ${AIDER_EXE}.`);
  const base = raw.endsWith('/v1') ? raw : `${raw}/v1`;
  const f = writeRunFiles(dir, base);
  const msgFile = path.join(dir, 'message.txt');
  fs.writeFileSync(msgFile, message, 'utf8');
  const args = [
    '--model', `openai/${MODEL}`, '--architect', '--editor-model', `openai/${MODEL}`, '--editor-edit-format', editorFormat,
    '--model-settings-file', f.settings, '--model-metadata-file', f.metadata,
    '--no-show-model-warnings', '--no-check-update', '--no-analytics', '--no-gitignore', '--yes-always', '--no-pretty', '--no-stream', '--no-fancy-input',
    '--no-suggest-shell-commands', '--no-detect-urls', '--auto-commits', '--no-dirty-commits', '--map-tokens', '1024', '--timeout', '1500',
    '--test-cmd', `node "${f.check}"`, '--auto-test',
    '--chat-history-file', path.join(dir, 'chat.history.md'), '--input-history-file', path.join(dir, 'input.history'), '--llm-history-file', path.join(dir, 'llm.history.txt'),
    ...edit.flatMap((x) => ['--file', x]), ...read.flatMap((x) => ['--read', x]),
    '--message-file', msgFile,
  ];
  // Only what Aider needs: no DATABASE_URL, tokens or other app secrets. The key travels in the environment only.
  const pick = ['PATH', 'SystemRoot', 'SystemDrive', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT', 'windir', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];
  const env: Record<string, string> = {};
  for (const k of pick) if (process.env[k]) env[k] = process.env[k] as string;
  Object.assign(env, { OPENAI_API_KEY: key, OPENAI_API_BASE: base, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', CI: '1' });

  return new Promise((resolve) => {
    const out = fs.openSync(path.join(dir, 'aider.log'), 'a');
    log(`aider: start (timebox ${Math.round(timeoutMs / 60000)} min, ${editorFormat}), edit=${edit.join(', ')}`);
    const child = spawn(AIDER_EXE, args, { cwd: root, env: env as unknown as NodeJS.ProcessEnv, windowsHide: true, stdio: ['ignore', out, out] });
    const slot = running.get(botId);
    if (slot) slot.child = child;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const done = (code: number | null) => {
      clearTimeout(timer);
      try { fs.closeSync(out); } catch {}
      log(`aider: exit ${code}${timedOut ? ' (timebox hit)' : ''}`);
      resolve({ code, timedOut, stopped: running.get(botId)?.stopped ?? false });
    };
    child.on('close', done);
    child.on('error', () => done(-1));
  });
}

// ------------------------------------------------------------------ 3. Umbra gates

/** Most failed typechecks inside any 15-minute window, from the check script's log. */
export function worstTypecheckWindow(checksLog: string): { worst: number; fails: string[] } {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(/* turbopackIgnore: true */ checksLog, 'utf8').split(/\r?\n/);
  } catch {}
  const fails = lines.filter((l) => / typecheck FAIL$/.test(l)).map((l) => l.split(' ')[0]);
  const times = fails.map((t) => Date.parse(t)).filter((n) => !Number.isNaN(n)).sort((a, b) => a - b);
  let worst = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while (times[i] - times[j] > WINDOW_MS) j++;
    worst = Math.max(worst, i - j + 1);
  }
  return { worst, fails };
}

const addedLines = (diff: string) => diff.split(/\r?\n/).filter((l) => l.startsWith('+') && !l.startsWith('+++'));

/** Simple no-op test heuristic over the added test lines. Returns problems ('' list = fine). */
export function noOpTestProblems(testDiff: string): string[] {
  const problems: string[] = [];
  const files = testDiff.split(/^diff --git /m).filter(Boolean);
  if (!files.length) return ['no test file was added or changed'];
  for (const chunk of files) {
    const name = /^a\/(\S+)/.exec(chunk)?.[1] ?? '?';
    const added = addedLines(chunk).map((l) => l.slice(1)).join('\n');
    const tests = (added.match(/\b(?:test|it)\s*\(/g) ?? []).length;
    const asserts = (added.match(/\b(?:assert(?:\.\w+)?|expect)\s*\(/g) ?? []).length;
    if (tests && asserts < tests) problems.push(`${name}: ${tests} test(s) but only ${asserts} assertion(s)`);
    if (/\bassert(?:\.ok)?\(\s*true\s*\)|expect\(\s*true\s*\)\.toBe\(\s*true\s*\)/.test(added)) problems.push(`${name}: asserts a constant true`);
    if (/\b(?:test|it)\.(?:skip|todo)\s*\(/.test(added)) problems.push(`${name}: skipped or todo test`);
    for (const m of added.matchAll(/assert\.(?:deepEqual|equal|strictEqual|deepStrictEqual)\(\s*([^,()]+),\s*([^,()]+)\s*\)/g)) {
      if (m[1].trim() === m[2].trim()) problems.push(`${name}: compares a value with itself (${m[1].trim()})`);
    }
    if (tests && !/from\s+['"][^'"]*(?:\/src\/|\.\.\/)/.test(added) && !/from\s+['"]@/.test(added)) problems.push(`${name}: does not import the code it tests`);
  }
  return problems;
}

/** Does the plan announce a removal or rename of `name` (a file path, file name or export name)? */
function planAllows(plan: string, name: string): boolean {
  const base = name.split('/').pop() ?? name;
  return plan.split(/\r?\n/).some((l) => /\b(REMOVE|RENAME)\b/.test(l) && (l.includes(name) || l.includes(base)));
}

/** Files that lost 50 or more lines, or more than 30% of their lines, since base. */
export function bigDeletions(root: string, base: string, plan: string): string[] {
  const out: string[] = [];
  for (const line of git(root, ['diff', '--numstat', `${base}..HEAD`]).out.split(/\r?\n/)) {
    const [add, del, file] = line.split('\t');
    const d = Number(del);
    if (!file || !Number.isFinite(d) || d === 0) continue;
    const before = git(root, ['show', `${base}:${file}`]);
    if (!before.ok) continue;
    const total = before.out.split(/\r?\n/).length;
    if ((d >= BIG_DELETE_LINES || d / Math.max(1, total) > BIG_DELETE_SHARE) && !planAllows(plan, file)) out.push(`${file}: -${d} of ${total} lines (+${add})`);
  }
  return out;
}

const EXPORT_VALUE_RE = /^export\s+(?:declare\s+)?(const|type|enum)\s+([A-Za-z_$][\w$]*)[^=]*=?([\s\S]*?);\s*$/gm;
function exportValues(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of text.matchAll(EXPORT_VALUE_RE)) {
    const body = m[3] ?? '';
    if (/=>|\bfunction\b|\(/.test(body.split('\n')[0] ?? '') && !/^\s*\[/.test(body)) continue;   // functions, calls: not plain values
    const lits = new Set<string>();
    for (const l of body.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"/g)) lits.add(l[1] ?? l[2] ?? '');
    const num = /^\s*(-?\d+(?:\.\d+)?)\s*$/.exec(body)?.[1];
    if (num) lits.add(`#${num}`);
    if (lits.size) out.set(m[2], lits);
  }
  return out;
}

/** Exported constants / unions whose existing string (or number) values were renamed or removed. */
export function changedExportValues(root: string, base: string, plan: string): string[] {
  const out: string[] = [];
  const files = git(root, ['diff', '--name-only', '--diff-filter=MR', `${base}..HEAD`]).out.split(/\r?\n/).filter((f) => /\.[cm]?[jt]sx?$/.test(f) && !TEST_FILE.test(f));
  for (const f of files) {
    const before = git(root, ['show', `${base}:${f}`]);
    if (!before.ok) continue;
    let now = '';
    try { now = fs.readFileSync(path.join(root, f), 'utf8'); } catch { continue; }
    const a = exportValues(before.out);
    const b = exportValues(now);
    for (const [name, vals] of a) {
      if (planAllows(plan, name)) continue;
      const after = b.get(name);
      if (!after) { if (!new RegExp(`export\\s[^\\n]*\\b${name}\\b`).test(now)) out.push(`${f}: ${name} was removed`); continue; }
      const lost = [...vals].filter((x) => !after.has(x));
      if (lost.length) out.push(`${f}: ${name} lost ${lost.map((x) => (x.startsWith('#') ? x.slice(1) : `'${x}'`)).join(', ')}`);
    }
  }
  return out;
}

async function gate(root: string, base: string, item: Item, startedAt: number, checksLog: string, aider: { timedOut: boolean; stopped: boolean }, log: (s: string) => void, plan = ''): Promise<{ verdicts: GateVerdict[]; commits: number; diffStat: string }> {
  const v: GateVerdict[] = [];
  const commits = Number(git(root, ['rev-list', '--count', `${base}..HEAD`]).out) || 0;
  const lastCommitAt = commits ? Date.parse(git(root, ['log', '-1', '--format=%cI']).out) : NaN;
  const minutes = commits ? (lastCommitAt - startedAt) / 60000 : NaN;
  v.push({
    name: 'Committed within 45 min',
    pass: commits > 0 && !aider.timedOut && minutes <= AIDER_TIMEBOX_MIN,
    note: commits ? `${commits} commit(s), last at ${minutes.toFixed(1)} min${aider.timedOut ? '; the timebox was hit' : ''}` : aider.stopped ? 'stopped before any commit' : 'no commit',
  });
  const tc = worstTypecheckWindow(checksLog);
  v.push({ name: 'At most 3 failed typechecks in any 15 min', pass: tc.worst <= MAX_TC_FAILS, note: `${tc.fails.length} failed typecheck(s); worst 15-min window ${tc.worst}${tc.fails.length ? ` (${tc.fails.join(', ')})` : ''}` });

  const diffStat = git(root, ['diff', '--stat', `${base}..HEAD`]).out;
  const pkgFiles = git(root, ['diff', '--name-only', `${base}..HEAD`, '--', 'packages']).out.split(/\r?\n/).filter(Boolean);
  v.push({ name: 'Real packages/ change', pass: pkgFiles.length > 0, note: pkgFiles.length ? pkgFiles.join(', ') : 'git diff base..HEAD -- packages is empty' });

  // Guardrail c: big deletions and changed exported values, unless the plan says REMOVE / RENAME.
  const dels = bigDeletions(root, base, plan);
  v.push({ name: 'No big deletions (unless planned)', pass: dels.length === 0, note: dels.length ? dels.join('; ') : 'none' });
  const vals = changedExportValues(root, base, plan);
  v.push({ name: 'Existing exported values unchanged (unless planned)', pass: vals.length === 0, note: vals.length ? vals.join('; ') : 'none' });

  const typecheck = await repoTypecheck(root, 180_000);
  v.push({ name: 'Typecheck', pass: !typecheck.ran || typecheck.clean, note: typecheck.ran ? (typecheck.clean ? 'clean' : `${typecheck.count} error(s): ${typecheck.errors.slice(0, 3).join(' | ')}`) : 'no typecheck script' });
  const tests = await runTests(root, null, 300_000);
  v.push({ name: 'Tests', pass: tests.ok, note: tests.summary });

  const fullDiff = git(root, ['diff', `${base}..HEAD`]).out;
  const anys = addedLines(fullDiff).filter((l) => /\bas\s+any\b/.test(l));
  v.push({ name: 'No new `as any`', pass: anys.length === 0, note: anys.length ? `${anys.length} added line(s): ${anys.slice(0, 3).map((l) => l.slice(1).trim()).join(' | ')}` : 'none' });

  const changed = git(root, ['diff', '--name-only', `${base}..HEAD`]).out.split(/\r?\n/).filter(Boolean);
  const testFiles = changed.filter((f) => TEST_FILE.test(f));
  const testDiff = testFiles.length ? git(root, ['diff', `${base}..HEAD`, '--', ...testFiles]).out : '';
  const problems = noOpTestProblems(testDiff);
  v.push({ name: 'Tests are not no-ops (heuristic)', pass: problems.length === 0, note: problems.length ? problems.join('; ') : `${testFiles.length} test file(s) look real` });

  if (commits > 0 && pkgFiles.length) {
    log('gate: 80B review of the tests against the Done-when');
    try {
      const srcDiff = git(root, ['diff', `${base}..HEAD`, '--', ...changed.filter((f) => !TEST_FILE.test(f))]).out.slice(0, 12_000);
      const review = await coderChat(
        MODEL,
        [
          { role: 'system', content: 'You review a finished checklist item strictly. Be brief.' },
          {
            role: 'user',
            content:
              `Item ${item.id}: ${item.title}\nDone when: ${item.doneWhen}\n\n## Code diff\n${srcDiff}\n\n## Test diff\n${testDiff.slice(0, 12_000) || '(no tests)'}\n\n` +
              'Do these tests actually prove the Done-when against the real code (would they fail if the feature were missing or broken), and does the code meet the Done-when? ' +
              'First line exactly "VERDICT: PASS" or "VERDICT: FAIL", then at most 4 short bullets.',
          },
        ],
        [],
        600,
        { temperature: 0 },
      );
      const text = review.message.content.trim();
      const pass = /^\s*VERDICT:\s*PASS\b/i.test(text);
      v.push({ name: '80B review vs Done-when', pass, note: text.replace(/^\s*VERDICT:\s*\w+\s*/i, '').replace(/\s+/g, ' ').slice(0, 600) || '(no reasons given)' });
    } catch (e) {
      v.push({ name: '80B review vs Done-when', pass: false, note: `review failed: ${(e as Error).message}` });
    }
  } else {
    v.push({ name: '80B review vs Done-when', pass: false, note: 'skipped: nothing committed in packages/' });
  }
  return { verdicts: v, commits, diffStat };
}

// ------------------------------------------------------------------ the item, start to finish

async function runItem(userId: string, botId: string, botName: string, root: string, item: Item): Promise<ItemScore> {
  const dir = path.join(os.homedir(), '.umbra-aider', `${new Date().toISOString().replace(/[:.]/g, '-')}-${item.id}`);
  fs.mkdirSync(dir, { recursive: true });
  const timeline = path.join(dir, 'timeline.log');
  const log = (s: string) => fs.appendFileSync(timeline, `${stamp()} ${s}\n`);
  const startedAt = Date.now();
  const base = git(root, ['rev-parse', 'HEAD']).out;
  log(`item ${item.id}: ${item.title} | base ${base.slice(0, 7)} | ${root}`);
  setQueue(botId, { note: `${item.id}: planning (Umbra / ${MODEL})` });

  let aider = { code: null as number | null, timedOut: false, stopped: false };
  let planNote = '';
  let allowed: string[] = [];
  let planText = '';
  let editorFormat: 'editor-whole' | 'editor-diff' = 'editor-whole';
  const guard: GateVerdict[] = [];
  const untrackedBefore = new Set(git(root, ['ls-files', '-o', '--exclude-standard']).out.split(/\r?\n/).filter(Boolean));
  try {
    const plan = await makePlan(root, item, log, path.join(dir, 'pick.txt'));
    planNote = plan.retried ? 'planner retried once after the token cap' : '';
    fs.writeFileSync(path.join(dir, 'plan.md'), plan.plan, 'utf8');
    planText = plan.plan;
    // Guardrail a: the plan's FILES section decides what may change.
    const fromPlan = planFiles(root, plan.plan);
    allowed = fromPlan.files.length ? fromPlan.files : plan.edit;
    log(`guard: plan files=${allowed.join(', ') || '(none)'}${fromPlan.refused.length ? ` refused=${fromPlan.refused.join(' | ')}` : ''}${fromPlan.files.length ? '' : ' (FILES section had no usable paths; using the file pick)'}`);
    if (fromPlan.refused.length) guard.push({ name: 'Plan paths', pass: true, note: `refused junk or unknown paths: ${fromPlan.refused.join(', ')}` });
    if (!allowed.length) throw new Error('The plan names no usable file to change.');
    // Guardrail b: diff-style edits when any planned file is big (no whole-file rewrites of large files).
    const big = allowed.filter((f) => { try { return fs.statSync(path.join(root, f)).size > BIG_FILE_BYTES; } catch { return false; } });
    editorFormat = big.length ? 'editor-diff' : 'editor-whole';
    if (big.length) log(`guard: editor-diff because of large file(s): ${big.join(', ')}`);
    const message =
      `Checklist item ${item.id} from ${item.checklistFile}: ${item.title}\nDone when: ${item.doneWhen}\n\n` +
      `Carry out this plan exactly (written by Umbra's planner):\n\n${plan.plan}\n\n` +
      `Only these files may change: ${allowed.join(', ')}. Any other change is reverted. ` +
      'After editing, the typecheck and the tests must both pass. No `as any`.';
    if (running.get(botId)?.stopped) throw new Error('stopped');
    setQueue(botId, { note: `${item.id}: Aider building` });
    const left = AIDER_TIMEBOX_MIN * 60000 - (Date.now() - startedAt);
    aider = await runAider(botId, root, dir, message, allowed, plan.read.filter((f) => !allowed.includes(f)), Math.max(60_000, left), log, editorFormat);
  } catch (e) {
    log(`error: ${(e as Error).message}`);
    if ((e as Error).message === 'stopped') aider.stopped = true;
  }
  // Aider's tag cache lands in the repo root; it is not part of the work.
  try { fs.rmSync(path.join(root, '.aider.tags.cache.v4'), { recursive: true, force: true }); } catch {}

  // Guardrail a, after the fact: anything committed outside the plan's files is put back.
  if (allowed.length) {
    const outside = revertOutside(root, base, allowed, log);
    guard.push({ name: 'Stayed inside the plan\u2019s files', pass: outside.length === 0, note: outside.length ? `reverted ${outside.length}: ${outside.join(', ')}` : allowed.join(', ') });
    const stray = strayUntracked(root, untrackedBefore, allowed);
    for (const f of stray) { try { fs.rmSync(path.join(root, f), { force: true }); } catch {} }
    if (stray.length) { log(`guard: removed ${stray.length} stray untracked file(s): ${stray.join(', ')}`); guard.push({ name: 'No stray files', pass: false, note: `removed: ${stray.join(', ')}` }); }
  }

  setQueue(botId, { note: `${item.id}: gating` });
  const g = await gate(root, base, item, startedAt, path.join(dir, 'checks.log'), aider, log, planText);
  g.verdicts.unshift(...guard);
  if (planNote) g.verdicts.unshift({ name: 'Planner', pass: true, note: planNote });
  const pass = g.verdicts.every((x) => x.pass);
  const minutes = (Date.now() - startedAt) / 60000;
  const report = [
    `# ${item.id} ${pass ? 'PASS' : 'FAIL'} (${minutes.toFixed(1)} min)`,
    `${item.title} - Done when: ${item.doneWhen}`,
    '',
    ...g.verdicts.map((x) => `- ${x.pass ? 'PASS' : 'FAIL'} ${x.name}: ${x.note}`),
    '',
    '```',
    g.diffStat || '(no changes)',
    '```',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'report.md'), report, 'utf8');
  log(`gate: ${pass ? 'PASS' : 'FAIL'}`);
  void userId;
  void botName;
  return { item: item.id, pass, verdicts: g.verdicts, runDir: dir, minutes, commits: g.commits, diffStat: g.diffStat };
}

/** Start the Aider-engine queue for this Flicker (in the background). Returns at once. */
export function startAiderQueue(userId: string, botId: string, botName: string, checklist: string, root: string): { started: boolean; error?: string } {
  if (running.has(botId)) return { started: false, error: 'An Aider run is already going for this Flicker.' };
  running.set(botId, { child: null, stopped: false });
  void (async () => {
    // Let the route answer first; the repo map and planning start on the next tick.
    await new Promise((r) => setTimeout(r, 0));
    let doneItems = 0;
    const passed: string[] = [];
    try {
      for (;;) {
        const q = getQueue(botId);
        if (!q || q.status !== 'running' || running.get(botId)?.stopped) return;
        const item = findItem(root, checklist, passed);
        if (!item) {
          setQueue(botId, { status: 'done', note: singleItemOf(checklist) ? `Could not find ${singleItemOf(checklist)} in the checklist.` : `All items done (${doneItems} passed).` });
          notifyRunEnd(userId, botId, `${botName}: checklist done`, `All items done (${doneItems} passed).`);
          return;
        }
        const score = await runItem(userId, botId, botName, root, item);
        const short = `${score.item} ${score.pass ? 'PASS' : 'FAIL'} (${score.minutes.toFixed(0)} min). ` + score.verdicts.filter((x) => !x.pass).map((x) => `${x.name}: ${x.note}`).join(' | ').slice(0, 500);
        if (running.get(botId)?.stopped) {
          setQueue(botId, { status: 'stopped', note: `Stopped by you. ${short} Report: ${score.runDir}` });
          return;
        }
        if (!score.pass) {
          setQueue(botId, { status: 'blocked', fails: 1, note: `${short} Report: ${score.runDir}` });
          notifyRunEnd(userId, botId, `${botName}: ${score.item} failed the gate`, short);
          return;
        }
        doneItems++;
        passed.push(score.item);
        setQueue(botId, { done_items: (getQueue(botId)?.doneItems ?? 0) + 1, fails: 0, note: `${short} Report: ${score.runDir}` });
        if (singleItemOf(checklist) || doneItems >= (getQueue(botId)?.maxItems ?? 1)) {
          setQueue(botId, { status: 'done' });
          notifyRunEnd(userId, botId, `${botName}: ${score.item} passed`, short);
          return;
        }
      }
    } catch (e) {
      setQueue(botId, { status: 'blocked', note: `Aider engine error: ${(e as Error).message}` });
    } finally {
      running.delete(botId);
    }
  })();
  return { started: true };
}
