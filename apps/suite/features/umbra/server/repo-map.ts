// features/umbra/server/repo-map.ts — helpers that let a Coder Flicker find its way without re-exploring:
//   - .umbra/MAP.md: source files and what each exports, regenerated when the repo changes,
//   - closestPath(): "did you mean …" for a mistyped path,
//   - symbolBlock() / findDefinitions(): a function or class by name, with line numbers,
//   - quickTypecheck(): tsc --noEmit for the package of a file that was just changed.

import 'server-only';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAP_MAX = 8000;
const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const SKIP_DIR = /(^|[\\/])(node_modules|dist|build|out|coverage|target|\.git|\.next|\.turbo|\.vite|\.umbra|vendor)([\\/]|$)/i;
const EXPORT_RE =
  /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_LIST_RE = /^export\s*\{([^}]*)\}/gm;
const KIND: Record<string, string> = { function: 'fn', 'function*': 'fn', class: 'class', interface: 'iface', type: 'type', enum: 'enum', const: 'const', let: 'let', var: 'var' };

function gitText(root: string, args: string[]): string | null {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

/** Source files under root, relative with forward slashes. Uses git when it can. */
function sourceFiles(root: string): string[] {
  const listed = gitText(root, ['ls-files', '-co', '--exclude-standard']);
  let files: string[] = [];
  if (listed !== null) files = listed.split(/\r?\n/).filter(Boolean);
  else {
    const walk = (dir: string, depth: number) => {
      if (depth > 8 || files.length > 4000) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (SKIP_DIR.test(full)) continue;
        if (e.isDirectory()) walk(full, depth + 1);
        else files.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    };
    walk(root, 0);
  }
  return files.filter((f) => SOURCE_EXT.test(f) && !SKIP_DIR.test(f) && !/\.min\.js$/i.test(f));
}

export function exportsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(EXPORT_RE)) out.push(`${m[2]}${KIND[m[1]] && !['const', 'fn', 'let', 'var'].includes(KIND[m[1]]) ? ` (${KIND[m[1]]})` : ''}`);
  for (const m of text.matchAll(EXPORT_LIST_RE)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && /^[A-Za-z_$][\w$]*$/.test(name)) out.push(name);
    }
  }
  if (/^export\s+default\b/m.test(text) && !out.some((x) => x.startsWith('default'))) out.push('default');
  return [...new Set(out)];
}

/** TypeScript under src/ first, then other src and TypeScript, then the rest; tests last. */
function rank(file: string): number {
  if (/(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\./i.test(file)) return 3;
  return (/(^|\/)src\//.test(file) ? 0 : 1) + (/\.(ts|tsx|mts|cts)$/i.test(file) ? 0 : 1);
}

interface Stamp { head: string; newest: number; count: number }

function stampOf(root: string, files: string[]): Stamp {
  const head = (gitText(root, ['rev-parse', 'HEAD']) ?? '').trim() || 'none';
  let newest = 0;
  for (const f of files) {
    try {
      const m = fs.statSync(/* turbopackIgnore: true */ path.join(root, f)).mtimeMs;
      if (m > newest) newest = m;
    } catch {}
  }
  return { head, newest: Math.floor(newest), count: files.length };
}

const stampLine = (s: Stamp) => `<!-- umbra-map head:${s.head} newest:${s.newest} files:${s.count} -->`;

const isTestFile = (f: string) => /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\./i.test(f);

/** Files changed but not committed, plus the last commit's files: these get full detail in a compact map. */
function recentFiles(root: string): Set<string> {
  const out = new Set<string>();
  for (const args of [['diff', '--name-only', 'HEAD'], ['ls-files', '-o', '--exclude-standard'], ['diff', '--name-only', 'HEAD~1', 'HEAD']]) {
    for (const f of (gitText(root, args) ?? '').split(/\r?\n/)) if (f.trim()) out.add(f.trim());
  }
  return out;
}

function buildMap(root: string, files: string[], stamp: Stamp): string {
  const sorted = [...files].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const names = new Map<string, string[]>();
  for (const f of sorted) {
    let found: string[] = [];
    try {
      const full = path.join(root, f);
      if (fs.statSync(/* turbopackIgnore: true */ full).size < 600_000) found = exportsOf(fs.readFileSync(/* turbopackIgnore: true */ full, 'utf8'));
    } catch {}
    names.set(f, found);
  }
  const header = `${stampLine(stamp)}\n# Repo map\n\nSource files and their exports (generated by Umbra; do not edit).\n\n`;
  const fullLine = (f: string) => {
    const n = names.get(f) ?? [];
    const shown = n.length > 8 ? [...n.slice(0, 8), `+${n.length - 8}`] : n;
    return `- ${f}${shown.length ? `: ${shown.join(', ')}` : ''}`;
  };

  // Tier 1: every file with its exports.
  const full = sorted.map(fullLine).join('\n');
  if (header.length + full.length <= MAP_MAX) return `${header}${full}\n`;

  // Tier 2: recently changed files in full, then every file grouped by folder with its top export
  // names only (tests counted per folder). Fewer names per file until it fits.
  const recent = sorted.filter((f) => recentFiles(root).has(f) && !isTestFile(f)).slice(0, 15);
  const dirs = new Map<string, string[]>();
  for (const f of sorted) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '.';
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir)!.push(f);
  }
  const order = [...dirs.keys()].sort((a, b) => Math.min(...dirs.get(a)!.map(rank)) - Math.min(...dirs.get(b)!.map(rank)) || a.localeCompare(b));
  const compact = (top: number) =>
    order
      .map((dir) => {
        const list = dirs.get(dir)!;
        const tests = list.filter(isTestFile).length;
        const parts = list
          .filter((f) => !isTestFile(f))
          .map((f) => {
            const base = f.slice(f.lastIndexOf('/') + 1);
            const n = (names.get(f) ?? []).map((x) => x.replace(/ \(.*\)$/, '')).slice(0, top);
            return n.length ? `${base}(${n.join(',')})` : base;
          });
        if (tests) parts.push(`+${tests} test${tests === 1 ? '' : 's'}`);
        return `- ${dir}/: ${parts.join(' ')}`;
      })
      .join('\n');
  const recentPart = recent.length ? `Recently changed (full detail):\n${recent.map(fullLine).join('\n')}\n\nAll source files (compact: folder, then file(top exports)):\n` : 'All source files (compact: folder, then file(top exports)):\n';
  for (const top of [3, 2, 1, 0]) {
    const body = recentPart + compact(top);
    if (header.length + body.length <= MAP_MAX) return `${header}${body}\n`;
  }
  const body = (recentPart + compact(0)).slice(0, MAP_MAX - header.length - 80);
  return `${header}${body.slice(0, body.lastIndexOf('\n'))}\n\n_(Map cut at the size cap; use host_search to find the rest.)_\n`;
}
/** Write .umbra/MAP.md for this workspace now. Returns the map text, or '' when there is nothing to map. */
export function refreshRepoMap(root: string): string {
  try {
    const files = sourceFiles(root);
    if (!files.length) return '';
    const text = buildMap(root, files, stampOf(root, files));
    fs.mkdirSync(/* turbopackIgnore: true */ path.join(root, '.umbra'), { recursive: true });
    fs.writeFileSync(/* turbopackIgnore: true */ path.join(root, '.umbra', 'MAP.md'), text, 'utf8');
    return text;
  } catch {
    return '';
  }
}

/** The workspace's map, regenerated first if HEAD moved or a source file is newer. */
export function ensureRepoMap(root: string): string {
  try {
    const file = path.join(root, '.umbra', 'MAP.md');
    const files = sourceFiles(root);
    if (!files.length) return '';
    const now = stampLine(stampOf(root, files));
    if (fs.existsSync(/* turbopackIgnore: true */ file)) {
      const old = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8');
      if (old.startsWith(now)) return old;
    }
    return refreshRepoMap(root);
  } catch {
    return '';
  }
}

/** For a Coder's instructions: the map (without its stamp line), or ''. */
export function repoMapSection(workspaceRoot?: string): string {
  if (!workspaceRoot) return '';
  const text = ensureRepoMap(workspaceRoot).replace(/^<!--.*-->\r?\n/, '').replace(/^# Repo map/m, '## Repo map (.umbra/MAP.md)').trim();
  return text;
}

// ------------------------------------------------------------------ did you mean

function distance(a: string, b: string): number {
  a = a.toLowerCase();
  b = b.toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length];
}

/** The nearest path that exists, fixing one mistyped name per level, or null. */
export function closestPath(full: string): string | null {
  const parts = path.resolve(full).split(path.sep);
  let cur = parts[0] + path.sep;
  let changed = false;
  for (let i = 1; i < parts.length; i++) {
    const want = parts[i];
    if (!want) continue;
    const exact = path.join(cur, want);
    if (fs.existsSync(/* turbopackIgnore: true */ exact)) {
      cur = exact;
      continue;
    }
    let names: string[] = [];
    try {
      names = fs.readdirSync(/* turbopackIgnore: true */ cur);
    } catch {
      return null;
    }
    let best = '';
    let bestD = Infinity;
    for (const n of names) {
      const d = distance(want, n);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    if (!best || bestD > Math.max(2, Math.floor(want.length / 3))) return null;
    cur = path.join(cur, best);
    changed = true;
  }
  return changed ? cur : null;
}

/** "The path X does not exist." plus a suggestion when there is a close one. */
export function missingPathMessage(full: string): string {
  const near = closestPath(full);
  return `The path "${full}" does not exist.${near ? ` Did you mean "${near}"?` : ''}`;
}

// ------------------------------------------------------------------ symbols

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function definitionRe(symbol: string): RegExp {
  const s = escape(symbol);
  return new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:(?:function\\*?|class|interface|type|enum|const|let|var)\\s+${s}\\b|${s}\\s*[:=]\\s*(?:async\\s*)?(?:function\\b|\\(|[A-Za-z_$][\\w$]*\\s*=>)|(?:(?:public|private|protected|static|readonly|async|get|set)\\s+)*${s}\\s*(?:<[^>]*>)?\\s*\\([^)]*\\)?\\s*(?::[^={]*)?\\{?\\s*$)`,
  );
}

/** Line range (1-based, inclusive) of a definition starting at `start`. Brace matching, capped. */
function blockEnd(lines: string[], start: number, cap = 300): number {
  let depth = 0;
  let opened = false;
  for (let i = start; i < lines.length && i < start + cap; i++) {
    const line = lines[i].replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
    for (const ch of line) {
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}') depth--;
    }
    if (opened && depth <= 0) return i + 1;
    if (!opened && /;\s*$/.test(line) && i >= start) return i + 1;
  }
  return Math.min(lines.length, start + cap);
}

/** Where `symbol` is defined in this text: [startLine, endLine] (1-based), or null. */
export function symbolBlock(text: string, symbol: string): [number, number] | null {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const re = definitionRe(symbol);
  const at = lines.findIndex((l) => re.test(l));
  if (at < 0) return null;
  // Keep a doc comment just above it.
  let from = at;
  while (from > 0 && /^\s*(\*|\/\*\*|\/\/)/.test(lines[from - 1]) && at - from < 15) from--;
  return [from + 1, blockEnd(lines, at)];
}

export interface Definition { file: string; line: number; snippet: string }

/** Definitions of `symbol` in the repo at root (git grep narrows, a regex confirms). */
export function findDefinitions(root: string, symbol: string, limit = 5): Definition[] {
  if (!/^[A-Za-z_$][\w$]*$/.test(symbol)) throw new Error('Give a plain name, e.g. "resolveMove".');
  const listed = gitText(root, ['grep', '-n', '-I', '-w', '-F', '-e', symbol, '--', '.']);
  const re = definitionRe(symbol);
  const found: Definition[] = [];
  const hits = (listed ?? '').split(/\r?\n/).filter(Boolean);
  for (const hit of hits) {
    const m = /^(.*?):(\d+):(.*)$/.exec(hit);
    if (!m || SKIP_DIR.test(m[1]) || !re.test(m[3])) continue;
    const full = path.join(root, m[1]);
    let snippet = m[3].trim();
    try {
      const lines = fs.readFileSync(/* turbopackIgnore: true */ full, 'utf8').replace(/\r\n/g, '\n').split('\n');
      const start = Number(m[2]);
      const end = Math.min(blockEnd(lines, start - 1), start + 39);
      snippet = lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n');
    } catch {}
    found.push({ file: m[1], line: Number(m[2]), snippet });
    if (found.length >= limit) break;
  }
  return found;
}

// ------------------------------------------------------------------ quick typecheck

function hasTypecheckScript(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    return Boolean(pkg.scripts?.typecheck);
  } catch {
    return false;
  }
}

function nearestTsconfig(file: string, root: string): string | null {
  let dir = path.dirname(file);
  const top = path.resolve(root);
  for (;;) {
    const cfg = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(/* turbopackIgnore: true */ cfg)) return cfg;
    if (path.resolve(dir) === top) return null;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * After a .ts/.tsx change in a workspace whose package.json has a typecheck script: tsc --noEmit for
 * the nearest tsconfig. Returns a short note for the tool result, or '' when it doesn't apply.
 */
export async function quickTypecheck(file: string, root: string | undefined, timeoutMs = 60_000): Promise<string> {
  if (!root || !/\.(ts|tsx|mts|cts)$/i.test(file) || !hasTypecheckScript(root)) return '';
  const cfg = nearestTsconfig(file, root);
  const tsc = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (!cfg || !fs.existsSync(/* turbopackIgnore: true */ tsc)) return '';
  const rel = path.relative(root, cfg).replace(/\\/g, '/');
  return new Promise((resolve) => {
    const child = spawn(process.platform === 'win32' ? 'cmd.exe' : tsc, process.platform === 'win32' ? ['/d', '/s', '/c', `""${tsc}" --noEmit --pretty false -p "${cfg}""`] : ['--noEmit', '--pretty', 'false', '-p', cfg], {
      cwd: root,
      windowsHide: true,
      windowsVerbatimArguments: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: process.env.USERPROFILE, ComSpec: process.env.ComSpec, APPDATA: process.env.APPDATA } as unknown as NodeJS.ProcessEnv,
    });
    let out = '';
    child.stdout?.on('data', (d) => { if (out.length < 200_000) out += String(d); });
    child.stderr?.on('data', (d) => { if (out.length < 200_000) out += String(d); });
    const timer = setTimeout(() => {
      try {
        if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      } catch {}
      resolve(`\n\nTypecheck (${rel}): timed out after ${Math.round(timeoutMs / 1000)}s; run npm run typecheck yourself.`);
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      const errors = out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l));
      if (code === 0 && !errors.length) return resolve(`\n\nTypecheck (${rel}): clean.`);
      const shown = errors.slice(0, 20).map((l) => l.replace(root + path.sep, '').trim());
      resolve(`\n\nTypecheck (${rel}): ${errors.length || 'some'} error${errors.length === 1 ? '' : 's'}${errors.length > 20 ? ' (first 20)' : ''}:\n${shown.join('\n') || out.trim().slice(0, 1500)}`);
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve('');
    });
  });
}
// ------------------------------------------------------------------ shell helper

interface Shell { code: number | null; out: string; timedOut: boolean }

/** Run a command line with cmd.exe in root (PATH only, no secrets in the environment), with a timeout. */
export function runCmd(root: string, line: string, timeoutMs: number): Promise<Shell> {
  return new Promise((resolve) => {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      cwd: root,
      windowsHide: true,
      windowsVerbatimArguments: true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: process.env.USERPROFILE, ComSpec: process.env.ComSpec, APPDATA: process.env.APPDATA, CI: '1' } as unknown as NodeJS.ProcessEnv,
    });
    let out = '';
    child.stdout?.on('data', (d) => { if (out.length < 400_000) out += String(d); });
    child.stderr?.on('data', (d) => { if (out.length < 400_000) out += String(d); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      } catch {}
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, timedOut });
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, out, timedOut });
    });
  });
}

function scripts(root: string): Record<string, string> {
  try {
    return (JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return {};
  }
}

// ------------------------------------------------------------------ unchanged-work cache

/**
 * A fingerprint of the repo's working state: HEAD plus every changed or new file's size and mtime
 * (.umbra/ excluded). Null when it isn't a git repo. Equal fingerprints mean nothing a build reads has changed.
 */
export function workFingerprint(root: string): string | null {
  const status = gitText(root, ['status', '--porcelain=v1', '-uall', '-z']);
  if (status === null) return null;
  const head = (gitText(root, ['rev-parse', 'HEAD']) ?? '').trim();
  const parts = status
    .split('\0')
    .filter((e) => e.length > 3)
    .map((e) => e.slice(3))
    .filter((f) => !f.startsWith('.umbra/'))
    .map((f) => {
      try {
        const st = fs.statSync(/* turbopackIgnore: true */ path.join(root, f));
        return `${f}:${st.size}:${Math.round(st.mtimeMs)}`;
      } catch {
        return `${f}:gone`;
      }
    })
    .sort();
  return `${head}|${parts.join(';')}`;
}

const workCache = new Map<string, { fp: string; epoch: number; at: number; value: unknown }>();
const workEpochs = new Map<string, number>();
const cacheKey = (root: string) => path.resolve(root).toLowerCase();

/** Something other than a plain look-around ran in this repo (a build, a script): earlier cached results may be stale. */
export function bumpWorkEpoch(root: string): void {
  const k = cacheKey(root);
  workEpochs.set(k, (workEpochs.get(k) ?? 0) + 1);
}

/**
 * Run fn, unless the same work already ran on this exact working state (same fingerprint, nothing else run since).
 * keep() says whether a result is worth reusing. cachedAgeS is set when the earlier result was returned.
 */
export async function memoWork<T>(root: string, key: string, fn: () => Promise<T>, keep: (value: T) => boolean): Promise<{ value: T; cachedAgeS?: number }> {
  const fp = workFingerprint(root);
  if (fp === null) return { value: await fn() };
  const k = `${cacheKey(root)}|${key}`;
  const epoch = workEpochs.get(cacheKey(root)) ?? 0;
  const hit = workCache.get(k);
  if (hit && hit.fp === fp && hit.epoch === epoch) return { value: hit.value as T, cachedAgeS: Math.round((Date.now() - hit.at) / 1000) };
  const value = await fn();
  if (keep(value)) workCache.set(k, { fp, epoch, at: Date.now(), value });
  else workCache.delete(k);
  return { value };
}

// ------------------------------------------------------------------ whole-repo typecheck

export interface TypecheckResult { ran: boolean; count: number; clean: boolean; timedOut: boolean; errors: string[]; cachedAgeS?: number }

export interface TscError { file: string; line: number; col: number; code: string; message: string }

/** Pull file(line,col): error TSxxxx: message lines out of a typecheck log. */
export function parseTscErrors(text: string): TscError[] {
  const out: TscError[] = [];
  const re = /^(.+?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({
      file: m[1].trim(),
      line: Number(m[2]),
      col: Number(m[3]),
      code: m[4],
      message: m[5].replace(/\s+/g, ' ').trim(),
    });
  }
  return out;
}

/** Stable set of typecheck errors (file + code + message), one per line, sorted. */
export function typecheckSignature(errors: TscError[]): string {
  const parts = errors.map((e) => {
    const file = e.file.replace(/\\/g, '/').replace(/^.*?(packages\/|apps\/)/, '$1');
    const msg = e.message.replace(/\s+/g, ' ').replace(/\. Did you mean[^.]+\.?/, '').trim();
    return `${file}:${e.code}:${msg}`;
  });
  return [...new Set(parts)].sort().join('\n');
}

function relInRepo(root: string, file: string): string {
  const full = path.isAbsolute(file) ? file : path.join(root, file);
  const rel = path.relative(root, full).replace(/\\/g, '/');
  return rel && !rel.startsWith('..') ? rel : file.replace(/\\/g, '/').replace(/^.*?(packages\/|apps\/)/, '$1');
}

function resolveImportFile(root: string, fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const from = path.isAbsolute(fromFile) ? fromFile : path.join(root, fromFile);
  const base = path.resolve(path.dirname(from), spec);
  const stems = [base, base.replace(/\.(js|mjs|cjs)$/i, '.ts'), base.replace(/\.(js|mjs|cjs)$/i, '.tsx'), base.replace(/\.jsx$/i, '.tsx')];
  const candidates: string[] = [];
  for (const s of stems) candidates.push(s, `${s}.ts`, `${s}.tsx`, `${s}.d.ts`, path.join(s, 'index.ts'), path.join(s, 'index.tsx'));
  const seen = new Set<string>();
  for (const c of candidates) {
    const key = path.resolve(c);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (fs.existsSync(/* turbopackIgnore: true */ c) && fs.statSync(/* turbopackIgnore: true */ c).isFile()) return c;
    } catch {}
  }
  return null;
}

function specifierIn(message: string): string | null {
  const m = /(?:Cannot find module|Module)\s+'([^']+)'|'([^']+)' has no exported member/.exec(message);
  return m?.[1] || m?.[2] || null;
}

function snippetAround(root: string, file: string, line: number, pad = 2): string {
  const full = path.isAbsolute(file) ? file : path.join(root, file);
  try {
    const lines = fs.readFileSync(/* turbopackIgnore: true */ full, 'utf8').replace(/\r\n/g, '\n').split('\n');
    const from = Math.max(1, line - pad);
    const to = Math.min(lines.length, line + pad);
    return lines.slice(from - 1, to).map((l, i) => `  ${from + i}${from + i === line ? '>' : ':'} ${l}`).join('\n');
  } catch {
    return '';
  }
}

function tsconfigSummary(root: string, file?: string): string {
  const start = file ? nearestTsconfig(path.isAbsolute(file) ? file : path.join(root, file), root) : null;
  const queue = [start, path.join(root, 'tsconfig.json'), path.join(root, 'tsconfig.base.json')].filter((x): x is string => Boolean(x));
  const seen = new Set<string>();
  const found: Partial<Record<'module' | 'moduleResolution' | 'allowImportingTsExtensions' | 'verbatimModuleSyntax', string>> = {};
  const used: string[] = [];
  const keys = ['module', 'moduleResolution', 'allowImportingTsExtensions', 'verbatimModuleSyntax'] as const;
  for (const f of queue) {
    const key = path.resolve(f);
    if (seen.has(key) || !fs.existsSync(/* turbopackIgnore: true */ f)) continue;
    seen.add(key);
    let text = '';
    try {
      text = fs.readFileSync(/* turbopackIgnore: true */ f, 'utf8');
    } catch {
      continue;
    }
    used.push(relInRepo(root, f));
    for (const name of keys) {
      if (found[name] !== undefined) continue;
      const m = new RegExp(`"${name}"\\s*:\\s*("[^"]+"|true|false)`).exec(text);
      if (m) found[name] = m[1].replace(/"/g, '');
    }
    const ext = /"extends"\s*:\s*"([^"]+)"/.exec(text);
    if (ext) queue.push(path.resolve(path.dirname(f), ext[1]));
  }
  const bits = keys.filter((k) => found[k] !== undefined).map((k) => `${k}=${found[k]}`);
  if (!bits.length) return '';
  return `tsconfig (${used.join(', then ')}): ${bits.join(', ')}. Prefer the import extension this repo already uses.`;
}

/** A typecheck log the model can act on: unique errors, a few lines of code, and the imported module's exports. */
export function diagnoseTypecheck(root: string, errors: TscError[]): string {
  if (!errors.length) return '';
  const shown: TscError[] = [];
  const seen = new Set<string>();
  for (const e of errors) {
    const k = `${relInRepo(root, e.file)}:${e.code}:${e.message}`;
    if (seen.has(k)) continue;
    seen.add(k);
    shown.push(e);
  }
  const out: string[] = [`Typecheck failed (${errors.length} error${errors.length === 1 ? '' : 's'}, ${shown.length} unique):`];
  for (const e of shown.slice(0, 20)) {
    out.push('', `${relInRepo(root, e.file)}:${e.line}:${e.col} ${e.code}: ${e.message}`);
    const snip = snippetAround(root, e.file, e.line);
    if (snip) out.push(snip);
    const spec = specifierIn(e.message);
    if (spec) {
      const resolved = resolveImportFile(root, e.file, spec);
      if (resolved) {
        try {
          const names = exportsOf(fs.readFileSync(/* turbopackIgnore: true */ resolved, 'utf8'));
          out.push(`  Module ${relInRepo(root, resolved)} exports: ${names.join(', ') || '(none found)'}.`);
        } catch {
          out.push(`  Module ${spec} could not be read.`);
        }
      } else if (spec.startsWith('.')) {
        out.push(`  Module ${spec} was not found next to this file.`);
      }
    }
  }
  if (shown.length > 20) out.push('', `...and ${shown.length - 20} more unique errors.`);
  const note = tsconfigSummary(root, shown[0]?.file);
  if (note) out.push('', note);
  return out.join('\n');
}

/** `npm run typecheck` in root: how many TS errors. ran=false when the repo has no typecheck script. */
export async function repoTypecheck(root: string, timeoutMs = 120_000): Promise<TypecheckResult> {
  if (!scripts(root).typecheck) return { ran: false, count: 0, clean: true, timedOut: false, errors: [] };
  const { value, cachedAgeS } = await memoWork(
    root,
    'repo-typecheck',
    async (): Promise<TypecheckResult> => {
      const r = await runCmd(root, 'npm run typecheck --silent', timeoutMs);
      const errors = r.out.split(/\r?\n/).filter((l) => /error TS\d+/.test(l)).map((l) => l.replace(root + path.sep, '').trim());
      const count = errors.length || (r.code !== 0 && !r.timedOut ? 1 : 0);
      return { ran: true, count, clean: !r.timedOut && r.code === 0 && !errors.length, timedOut: r.timedOut, errors };
    },
    (v) => !v.timedOut,
  );
  return { ...value, cachedAgeS };
}

// ------------------------------------------------------------------ related tests

/** Test files that import one of `changed` (relative paths), or are named after one. */
export function relatedTests(root: string, changed: string[]): string[] {
  const tests = sourceFiles(root).filter(isTestFile);
  const found = new Set<string>();
  for (const c of changed.map((x) => x.replace(/\\/g, '/'))) {
    if (isTestFile(c)) {
      if (tests.includes(c)) found.add(c);
      continue;
    }
    const file = c.slice(c.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
    const base = file === 'index' ? c.split('/').slice(-2, -1)[0] ?? file : file;
    if (!base) continue;
    const importRe = new RegExp(`(?:from|require\\(|import\\()\\s*['"][^'"]*[/'"]${escape(base)}(?:\\.[cm]?[jt]sx?|\\/index(?:\\.[cm]?[jt]sx?)?)?['"]`);
    for (const t of tests) {
      if (found.has(t)) continue;
      const tName = t.slice(t.lastIndexOf('/') + 1);
      if (tName.startsWith(`${base}.`)) {
        found.add(t);
        continue;
      }
      try {
        if (importRe.test(fs.readFileSync(/* turbopackIgnore: true */ path.join(root, t), 'utf8'))) found.add(t);
      } catch {}
    }
  }
  return [...found].sort();
}

/** Files changed since HEAD (tracked and new), relative with forward slashes. */
export function changedFiles(root: string, staged = false): string[] {
  const lists = staged ? [['diff', '--cached', '--name-only']] : [['diff', '--name-only', 'HEAD'], ['ls-files', '-o', '--exclude-standard']];
  const out = new Set<string>();
  for (const args of lists) for (const f of (gitText(root, args) ?? '').split(/\r?\n/)) if (f.trim() && !f.startsWith('.umbra/')) out.add(f.trim());
  return [...out];
}

export interface TestResult { ran: boolean; ok: boolean; timedOut: boolean; summary: string; output: string }

/** Run the repo's tests: all of them (files null), or just these files with the repo's runner. */
export async function runTests(root: string, files: string[] | null, timeoutMs = 120_000): Promise<TestResult> {
  const script = scripts(root).test;
  if (!script) return { ran: false, ok: true, timedOut: false, summary: 'no test script', output: '' };
  let line = 'npm run test --silent';
  if (files) {
    if (!files.length) return { ran: false, ok: true, timedOut: false, summary: 'no related tests found', output: '' };
    const args = files.map((f) => `"${f}"`).join(' ');
    if (/vitest/.test(script)) line = `npx vitest run ${args}`;
    else if (/jest/.test(script)) line = `npx jest ${args}`;
    else if (/node\s+(?:[^&|]*\s)?--test/.test(script)) line = `node --test ${args}`;
    else return { ran: false, ok: true, timedOut: false, summary: 'unknown test runner; run the test script instead', output: '' };
  }
  // Passing results are reused while nothing has changed (a failing run is always repeated).
  const { value: r } = await memoWork(root, `tests:${line}`, () => runCmd(root, line, timeoutMs), (v) => !v.timedOut && v.code === 0);
  const pass = /^# pass (\d+)/m.exec(r.out)?.[1] ?? /Tests:?\s+(?:\d+ failed, )?(\d+) passed/.exec(r.out)?.[1];
  const fail = /^# fail (\d+)/m.exec(r.out)?.[1] ?? /Tests:?\s+(\d+) failed/.exec(r.out)?.[1];
  const ok = !r.timedOut && r.code === 0;
  const what = files ? `${files.length} related test file${files.length === 1 ? '' : 's'}` : 'full suite';
  const summary = r.timedOut
    ? `${what}: timed out after ${Math.round(timeoutMs / 1000)}s`
    : `${what}: ${ok ? 'passed' : 'FAILED'}${pass ? ` (${pass} passed${fail && fail !== '0' ? `, ${fail} failed` : ''})` : ''}`;
  const tail = r.out.trim().split(/\r?\n/).slice(ok ? -6 : -40).join('\n');
  return { ran: true, ok, timedOut: r.timedOut, summary, output: tail };
}

// ------------------------------------------------------------------ lessons

const LESSON_MAX = 30;

/** Add one line to the Lessons section of .umbra/PROJECT.md (no duplicates, newest last, at most 30). */
export function addLesson(root: string, text: string): { added: boolean; count: number } {
  const lesson = text.replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, 240);
  if (!lesson) throw new Error('Give the lesson as one short sentence.');
  const file = path.join(root, '.umbra', 'PROJECT.md');
  fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
  let doc = fs.existsSync(/* turbopackIgnore: true */ file) ? fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8') : '# Project memory\n';
  const nl = doc.includes('\r\n') ? '\r\n' : '\n';
  const lines = doc.split(/\r?\n/);
  let start = lines.findIndex((l) => /^##\s+Lessons\b/i.test(l));
  if (start < 0) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push('', '## Lessons', '');
    start = lines.length - 2;
  }
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const items = lines.slice(start + 1, end).filter((l) => /^\s*[-*]\s+/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, '').trim());
  // Collapse any later ## Lessons sections into this one so the heading is never duplicated.
  for (let i = lines.length - 1; i > end; i--) {
    if (!/^##\s+Lessons\b/i.test(lines[i])) continue;
    const stop = (() => { const j = lines.findIndex((l, k) => k > i && /^##\s/.test(l)); return j < 0 ? lines.length : j; })();
    items.push(...lines.slice(i + 1, stop).filter((l) => /^\s*[-*]\s+/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, '').trim()));
    lines.splice(i, stop - i);
  }
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const added = !items.some((i) => norm(i) === norm(lesson));
  if (added) items.push(lesson);
  const kept = items.slice(-LESSON_MAX);
  lines.splice(start + 1, end - start - 1, ...kept.map((i) => `- ${i}`), ...(end < lines.length ? [''] : []));
  doc = lines.join(nl);
  if (!doc.endsWith(nl)) doc += nl;
  fs.writeFileSync(/* turbopackIgnore: true */ file, doc, 'utf8');
  return { added, count: kept.length };
}

// ------------------------------------------------------------------ checkpoint and rollback

export interface Checkpoint { root: string; head: string; base: string; untracked: string[] }

/** What the repo looks like now, without changing anything (git stash create keeps the work tree as is). */
export function makeCheckpoint(root: string): Checkpoint | null {
  const head = (gitText(root, ['rev-parse', 'HEAD']) ?? '').trim();
  if (!head) return null;
  const stash = (gitText(root, ['stash', 'create']) ?? '').trim();
  const untracked = (gitText(root, ['ls-files', '-o', '--exclude-standard']) ?? '').split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
  return { root, head, base: stash || head, untracked };
}

/** Whether a commit was made since the checkpoint. */
export function committedSince(cp: Checkpoint): boolean {
  return (gitText(cp.root, ['rev-parse', 'HEAD']) ?? '').trim() !== cp.head;
}

/**
 * Put every file changed since the checkpoint back as it was. The changed versions are copied to
 * .umbra/rollback/<id>/ first, so nothing is lost. Returns the files restored or moved aside.
 */
export function rollbackTo(cp: Checkpoint, id: string): string[] {
  const { root } = cp;
  const keep = path.join(root, '.umbra', 'rollback', id.replace(/[^\w.-]/g, '_'));
  const tracked = (gitText(root, ['diff', '--name-only', cp.base]) ?? '').split(/\r?\n/).map((f) => f.trim()).filter((f) => f && !f.startsWith('.umbra/'));
  const before = new Set(cp.untracked);
  const fresh = (gitText(root, ['ls-files', '-o', '--exclude-standard']) ?? '').split(/\r?\n/).map((f) => f.trim()).filter((f) => f && !before.has(f) && !f.startsWith('.umbra/'));
  const done: string[] = [];
  const save = (rel: string) => {
    const from = path.join(root, rel);
    if (!fs.existsSync(/* turbopackIgnore: true */ from)) return;
    const to = path.join(keep, rel);
    fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(to), { recursive: true });
    fs.copyFileSync(/* turbopackIgnore: true */ from, to);
  };
  for (const rel of tracked) {
    save(rel);
    const inBase = spawnSync('git', ['-C', root, 'cat-file', '-e', `${cp.base}:${rel}`], { windowsHide: true }).status === 0;
    if (inBase) {
      if (spawnSync('git', ['-C', root, 'restore', `--source=${cp.base}`, '--worktree', '--', rel], { windowsHide: true }).status === 0) done.push(rel);
    } else {
      try {
        fs.rmSync(/* turbopackIgnore: true */ path.join(root, rel), { force: true });
        done.push(rel);
      } catch {}
    }
  }
  for (const rel of fresh) {
    save(rel);
    try {
      fs.rmSync(/* turbopackIgnore: true */ path.join(root, rel), { force: true });
      done.push(rel);
    } catch {}
  }
  return done;
}