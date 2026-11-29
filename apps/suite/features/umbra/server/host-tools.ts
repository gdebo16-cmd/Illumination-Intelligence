// features/umbra/server/host-tools.ts - the Coder side's tools for the REAL Raider (the PC this app runs on):
// run a PowerShell command, read / list / write / edit files, and run git in a folder.
//
// Safety:
//   - Ordinary work runs straight away: reading, listing, searching, builds and tests, editing files
//     in your user folder, git add / commit / status / diff / log and the like.
//   - Risky work waits for your OK first, on the same Approve / Deny card Prod control and Cursor
//     agents use (features/umbra/server/prod-control.ts, requestApproval): deleting, moving or overwriting with a
//     command, killing processes, shutdown / restart, registry, formats and disks, execution policy,
//     installs, network / firewall / user / permission changes, anything elevated, git push / rebase / merge,
//     npm publish, and writes under C:\Windows or Program Files.
//     The card shows the exact command. Nothing runs until you approve; no answer in 10 minutes means no.
//     git reset --hard, push --force, clean -fd, and checkout of others' work are refused outright, not sent for approval.
//   - Secrets are never shown. Commands and tools that touch .env files, keys or env-variable dumps are
//     refused outright, the shell a command runs in doesn't get this server's secret variables, and every
//     result is scrubbed of tokens, keys and passwords before the model or the chat sees it.
//   - The command classifier reads the command's text, so it can't see inside a script or a program
//     (npm run, node file.js). That is the limit of this safety net; the approvals cover what they can see.

import 'server-only';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { locate } from '@/core/chat/text-match';
import { currentApproval, requestApproval, setApprovalOutcome } from './prod-control';
import { COPY_HINT, type ApprovalView, type ToolContext, type ToolDef, type ToolResult } from './types';
import { isInsideWorkspace } from './workspace-root';
import { addLesson, bumpWorkEpoch, changedFiles, closestPath, diagnoseTypecheck, exportsOf, findDefinitions, missingPathMessage, memoWork, parseTscErrors, quickTypecheck, refreshRepoMap, relatedTests, repoTypecheck, runTests, symbolBlock, typecheckSignature } from './repo-map';
import { coderChat } from './coder-model';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clipText = (text: string, n: number) => (text.length > n ? `${text.slice(0, n)}…` : text);

const POLL_MS = 1500;
const COMMAND_CHAR_LIMIT = 20_000;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 900;
const OUTPUT_CAP = 12_000; // characters handed back to the model
const FILE_BYTE_LIMIT = 2_000_000;
const WRITE_CHAR_LIMIT = 400_000;
const READ_CHAR_LIMIT = 16_000;
const LIST_LIMIT = 300;
const DETAIL_LINE = 700;

// ------------------------------------------------------------------ secrets

const SAFE_ENV_TEMPLATE = /\.env\.(example|sample|template|defaults?)$/i;
/** Files and folders that hold passwords, keys or tokens: never read, written or run through a command. */
const SECRET_PATH =
  /(^|[\\/])\.env(\.[\w-]+)?$|\.(pem|key|pfx|p12|ppk|kdbx)$|(^|[\\/])id_(rsa|ed25519|ecdsa|dsa)|(^|[\\/])api-key[\w.-]*$|refract_ed25519|(^|[\\/])\.(ssh|gnupg|aws|azure|kube)([\\/]|$)|(^|[\\/])\.(npmrc|netrc|git-credentials|pypirc)$|(^|[\\/])credentials(\.\w+)?$/i;
export const isSecretPath = (p: string): boolean => SECRET_PATH.test(p) && !SAFE_ENV_TEMPLATE.test(p);

/** A command that names a secret file or dumps the environment. These are refused, not sent for approval. */
const SECRET_COMMAND: [RegExp, string][] = [
  [/(^|[\s\\/'"=(])\.env(\.(?!example\b|sample\b|template\b|defaults?\b)[\w-]+)?(?=$|[\s'"`;|&)])/i, 'a .env file'],
  [/(^|[\s\\/'"=(])(id_(rsa|ed25519|ecdsa|dsa)|refract_ed25519|api-key[\w.]*|\.git-credentials|\.netrc|\.npmrc|\.pypirc)(?=$|[\s'"`;|&)])/i, 'a key or password file'],
  [/[\\/]\.(ssh|gnupg|aws|azure|kube)([\\/]|\b)/i, 'a keys folder'],
  [/(^|[\s'"(])(get-childitem|gci|dir|ls|get-item|gi|get-content|gc|cat|type)\s+(-path\s+|-literalpath\s+)?['"]?env:/i, 'the environment variables'],
  [/\[(system\.)?environment\]::getenvironmentvariable/i, 'the environment variables'],
  [/(^|[\s;|&(])(printenv|cmdkey|vaultcmd|mimikatz)(?![\w-])/i, 'stored credentials'],
  [/(^|[;|&(]\s*)set\s*($|[;|&)])/i, 'the environment variables'],
  [/get-credential|convertfrom-securestring|\bgit\s+credential\b/i, 'stored credentials'],
  [/\$env:[\w]*(token|secret|password|passwd|api_?key|database_url|credential)/i, 'a secret environment variable'],
];

/** Server variables a command must not inherit. */
const SECRET_ENV = /(key|token|secret|passw|credential|database_url|^cursor_|^github_|^coder_|^session_)/i;
const HIDDEN_ENV = /^(next_|npm_|node_env$|port$|git_config_)/i;
function cleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(process.env)) if (!SECRET_ENV.test(name) && !HIDDEN_ENV.test(name)) env[name] = value;
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_PAGER = 'cat';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

const secretValues = (): string[] =>
  Object.entries(process.env)
    .filter(([name, value]) => SECRET_ENV.test(name) && (value ?? '').length >= 8)
    .map(([, value]) => value as string);

/** Tokens, keys and passwords removed from text before anyone reads it. */
export function scrubSecrets(text: string, lineLevel = false): string {
  let out = text;
  for (const value of secretValues()) if (out.includes(value)) out = out.split(value).join('[hidden]');
  out = out
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[private key hidden]')
    .replace(/\b(ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/g, '[token hidden]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[token hidden]')
    .replace(/\bcrsr_[A-Za-z0-9]{10,}/g, '[key hidden]')
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, '[key hidden]')
    .replace(/\b(xox[abprs]-)[A-Za-z0-9-]{10,}/g, '[token hidden]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, '$1[hidden]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[hidden]@')
    .replace(/(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"]+/gi, '$1://[hidden]');
  // NAME=value lines that look like secrets (only for command output, where an env dump would show up).
  if (lineLevel) {
    out = out.replace(/^(\s*(?:export\s+|set\s+)?[A-Za-z0-9_.-]*(?:key|token|secret|password|passwd|database_url|credential)[A-Za-z0-9_.-]*\s*[=:]\s*)\S.*$/gim, '$1[hidden]');
  }
  return out;
}

// ------------------------------------------------------------------ what needs your OK

/** [pattern, reason]. A command matching any of these waits for approval. Matched on the command's text. */
const W = String.raw`(?<![\w.$-])`; // not in the middle of a word / not a property
const E = String.raw`(?![\w-])`;
const word = (names: string) => new RegExp(`${W}(?:${names})${E}`, 'i');
const RISKY_COMMAND: [RegExp, string][] = [
  [word('rm|rmdir|rd|del|erase|ri|remove-item|remove-itemproperty|clear-recyclebin'), 'deletes files or folders'],
  [word('mv|move|move-item|mi|ren|rename|rename-item|rni'), 'moves or renames files'],
  [word('set-content|sc|out-file|clear-content|clc|tee-object|tee|xcopy|robocopy'), 'can overwrite files'],
  [/(?<![\w.$-])(?:cp|copy|copy-item|cpi)(?![\w-]).*(?:-force|\s\/y\b)/i, 'copies over existing files'],
  [/\.(rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|rename|renameSync|writeFile|writeFileSync|copyFile|copyFileSync|rmtree)\s*\(/, 'deletes or overwrites files from code'],
  [/\b(fs\.(rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|rename|renameSync|writeFile|writeFileSync|copyFile|copyFileSync)|shutil\.(rmtree|move)|os\.(remove|unlink|rename|rmdir)|\.rmtree|\]::Delete|\]::Move|\]::WriteAll\w*|\.Delete\()/i, 'deletes or overwrites files from code'],
  [word('diskpart|format-volume|clear-disk|remove-partition|initialize-disk|set-partition|bcdedit|vssadmin|cipher|chkdsk|manage-bde'), 'formats, partitions or changes disks'],
  [/(?<![\w.$-])format(\.com)?\s+[a-z]:/i, 'formats a drive'],
  [word('reg|reg\\.exe|regedit|new-itemproperty|set-itemproperty|new-item\\s+hk\\w+:'), 'changes the registry or item properties'],
  [/\bhk(lm|cu|cr|u|cc):|\bhkey_/i, 'touches the registry'],
  [word('set-executionpolicy'), 'changes the execution policy'],
  [word('stop-process|spps|kill|taskkill|stop-service|restart-service|spsv|wmic'), 'stops processes or services'],
  [word('shutdown|restart-computer|stop-computer|logoff|wininit'), 'shuts down, restarts or logs off the PC'],
  [/\bgit\b[^|;&\n]*\b(push|reset|clean|rebase|restore|filter-branch|update-ref|reflog|gc|prune|merge|cherry-pick|revert|clone|apply|am|worktree|submodule|stash\s+(drop|clear|pop)|branch\s+-[dDmM]|checkout\s+(-f|--force|--|\.))(?![\w-])/i, 'a git command that publishes or discards work'],
  [/\bgit\b[^|;&\n]*(--force|--force-with-lease|--hard|--no-verify|\s-f\b)/i, 'a forced or hook-skipping git command'],
  [/\b(npm|yarn|pnpm|npx|cargo|twine|gem)\b[^|;&\n]*\b(publish|unpublish|deprecate|adduser|login|token|owner|upload|push)\b/i, 'publishes or logs in to a package registry'],
  [/\bgh\b[^|;&\n]*\b(delete|create|merge|release|auth|secret|push)\b/i, 'changes things on GitHub'],
  [/\b(winget|choco|chocolatey|scoop|msiexec|apt(-get)?|brew|pip3?|pipx|conda|gem|cargo|go|dotnet\s+tool|code|cursor)\s+(install|add|get|--install-extension)\b/i, 'installs software'],
  [/\b(npm|pnpm|yarn)\b[^|;&\n]*\b(i|install|add|global)\b[^|;&\n]*(\s-g\b|--global|--location[= ]global)/i, 'installs software globally'],
  [word('install-module|install-package|install-script|install-windowsfeature|enable-windowsoptionalfeature|disable-windowsoptionalfeature|add-windowspackage|add-appxpackage|dism'), 'installs or changes Windows features'],
  [/(^|[\\/\s])[\w.-]*(setup|install(er)?)[\w.-]*\.(exe|msi)\b|\.msi\b/i, 'runs an installer'],
  [/(-outfile|\s-o\s|\s-O\s|--output\b|start-bitstransfer|\bbitsadmin\b|downloadfile|downloadstring)/i, 'downloads a file'],
  [word('iex|invoke-expression|invoke-command|icm'), 'runs text as a command'],
  [/(-encodedcommand|\s-enc\s|frombase64string)/i, 'runs hidden (encoded) code'],
  [word('netsh|new-netfirewallrule|set-netfirewallrule|remove-netfirewallrule|enable-netfirewallrule|disable-netfirewallrule|set-netfirewallprofile|set-netipaddress|new-netipaddress|remove-netipaddress|set-dnsclient|set-dnsclientserveraddress|set-netadapter|enable-netadapter|disable-netadapter|set-netconnectionprofile|enable-psremoting|winrm|set-mppreference|add-mppreference'), 'changes network, firewall or security settings'],
  [/\bipconfig\s+\/(release|renew|flushdns|registerdns)|\broute\s+(add|delete|change)\b|\bnet\s+(user|localgroup|accounts|share|use|stop|start|session|view)\b/i, 'changes network, user or service settings'],
  [word('new-localuser|set-localuser|remove-localuser|disable-localuser|enable-localuser|add-localgroupmember|remove-localgroupmember|icacls|cacls|takeown|set-acl|runas|psexec|sudo|gsudo|secedit|auditpol|gpupdate'), 'changes users or permissions, or runs elevated'],
  [/-verb\s+runas|\brunas\b/i, 'runs elevated (as administrator)'],
  [word('start-process|saps'), 'starts another program'],
  [word('schtasks|new-scheduledtask|register-scheduledtask|unregister-scheduledtask|set-scheduledtask|new-service|set-service|sc\\.exe|setx|mklink|attrib|ssh|scp|sftp|ssh-keygen|ssh-add'), 'changes scheduled tasks, services, links, attributes or logs in over the network'],
  [/\[environment\]::setenvironmentvariable|new-item[^|;&\n]*-itemtype\s+(symboliclink|junction|hardlink)/i, 'changes environment settings or makes links'],
  [/[a-z]:[\\/]+(windows|program files( \(x86\))?|programdata)([\\/]|$|\b)|%(windir|systemroot|programfiles|programfiles\(x86\)|programdata)%|\$env:(windir|systemroot|programfiles|programdata)/i, 'touches C:\\Windows, Program Files or ProgramData'],
];

/** Why a command in this text needs approval (empty: it runs straight away). */
export function commandRisks(command: string): string[] {
  const text = command.replace(/\d?>\s*(\$null|nul)\b/gi, '').replace(/\d>&\d/g, '');
  const reasons = new Set<string>();
  for (const [pattern, reason] of RISKY_COMMAND) if (pattern.test(text)) reasons.add(reason);
  if (/(?<![>\-=<])>(?![>=])/.test(text)) reasons.add('writes a file with > (can overwrite)');
  const gits = gitInvocations(command);
  if (gits.length && gits.every(isSafePathUnstage)) {
    reasons.delete('a git command that publishes or discards work');
    reasons.delete('a forced or hook-skipping git command');
  }
  return [...reasons];
}

/** A reason to refuse a command outright (it goes for secrets), or null. */
export function secretCommandReason(command: string): string | null {
  for (const [pattern, what] of SECRET_COMMAND) if (pattern.test(command)) return what;
  return null;
}

const UNDO_HINT = 'To undo your own edits, use the copies in .umbra/rollback/<runId>/ or git restore on the specific files you changed this run.';

/** Destructive git that must never run, even from host_run, and is not sent for approval. */
export function refusedGitCommandReason(command: string): string | null {
  if (/\bgit\b[^|;&\n]*\breset\b[^|;&\n]*--hard/i.test(command)) return `git reset --hard is never allowed. ${UNDO_HINT}`;
  if (/\bgit\b[^|;&\n]*\bpush\b[^|;&\n]*(--force|--force-with-lease|\s-f\b)/i.test(command)) return 'git push --force is never allowed.';
  if (/\bgit\b[^|;&\n]*\bclean\b/i.test(command)) return `git clean (including clean -fd) is never allowed. ${UNDO_HINT}`;
  if (/\bgit\b[^|;&\n]*\bcheckout\b/i.test(command) && !/\bcheckout\b[^|;&\n]*\s(-b|-B|--orphan)\b/i.test(command)) {
    return `git checkout of existing branches or others' work is never allowed. ${UNDO_HINT}`;
  }
  return null;
}

// ------------------------------------------------------------------ paths

const HOME = os.homedir();
const isInside = (parent: string, child: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const SYSTEM_DIRS = [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', process.env.ProgramData || 'C:\\ProgramData'];
const isSystemPath = (p: string) => SYSTEM_DIRS.some((dir) => isInside(path.resolve(dir), p));

/** An absolute path from the model (relative ones are taken from cwd, or the user folder). */
function resolvePath(given: unknown, base = HOME): string {
  const raw = str(given).replace(/^["']|["']$/g, '');
  if (!raw) throw new Error('Give a path.');
  const full = path.resolve(base, raw.replace(/^~(?=$|[\\/])/, HOME));
  // The real location, following shortcuts, for the checks below.
  let probe = full;
  while (!fs.existsSync(/* turbopackIgnore: true */ probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = fs.existsSync(/* turbopackIgnore: true */ probe) ? path.join(fs.realpathSync(/* turbopackIgnore: true */ probe), path.relative(probe, full)) : full;
  if (isSecretPath(full) || isSecretPath(real)) throw new Error('That path may hold passwords or keys, so it\u2019s off limits.');
  return full;
}

/** Refuse paths outside the chat's workspace, when one is set. */
function sandbox(full: string, ctx: ToolContext): string {
  const root = ctx.workspaceRoot;
  if (!root) return full;
  const realRoot = path.resolve(root);
  let probe = full;
  while (!fs.existsSync(/* turbopackIgnore: true */ probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const real = fs.existsSync(/* turbopackIgnore: true */ probe)
    ? path.join(fs.realpathSync(/* turbopackIgnore: true */ probe), path.relative(probe, full))
    : full;
  if (!isInsideWorkspace(realRoot, full) && !isInsideWorkspace(realRoot, real)) {
    throw new Error(`That path is outside the workspace (${realRoot}). Stay inside that folder, or use a path relative to it. The path was: ${full}`);
  }
  return full;
}

// A model that writes Windows paths with single backslashes in its tool JSON can end up with "\t" read as a TAB,
// "\r" as a carriage return and so on, and long paths sometimes come back with the workspace folder name garbled
// (a made-up folder, a stray space). Put those right before the path is used.
const CONTROL_ESCAPES: Record<string, string> = { '\t': '\\t', '\n': '\\n', '\r': '\\r', '\b': '\\b', '\f': '\\f', '\v': '\\v', '\0': '\\0' };
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f]/g;

/** Control characters inside a path or folder name go back to the backslash sequences they came from. */
export function repairControlChars(text: string): string {
  return text.replace(CONTROL_CHARS, (ch) => CONTROL_ESCAPES[ch] ?? `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * If a path sits under the workspace's parent folders but one or more folder names are a near-miss
 * (edit distance) of the real workspace path — e.g. dell-tenebris-coder-test, or Products vs Projects —
 * re-root the rest inside the real workspace. Returns null when the path doesn't look like that.
 * The remainder does not have to exist (so a second typo becomes "not found" inside the workspace,
 * not "outside the workspace"). A name that already exists as a real sibling folder is left alone.
 */
export function snapToWorkspace(full: string, root: string): string | null {
  const rootAbs = path.resolve(root);
  const winRoot = path.parse(rootAbs).root;
  const rootSegs = rootAbs.split(/[\\/]+/).filter(Boolean);
  const segs = path.resolve(full).split(/[\\/]+/).filter(Boolean);
  if (rootSegs.length < 2 || segs.length < rootSegs.length) return null;
  const snapped = [...segs];
  let changed = false;
  for (let i = 0; i < rootSegs.length; i++) {
    if (sameName(snapped[i], rootSegs[i])) continue;
    const threshold = Math.max(3, Math.floor(rootSegs[i].length / 4));
    if (editDistance(snapped[i], rootSegs[i]) > threshold) return null;
    const parent = winRoot + rootSegs.slice(0, i).join(path.sep);
    const typoAt = path.join(parent, snapped[i]);
    if (fs.existsSync(/* turbopackIgnore: true */ typoAt)) return null;
    snapped[i] = rootSegs[i];
    changed = true;
  }
  if (!changed) return null;
  return winRoot + snapped.join(path.sep);
}

/** A path the model gave, repaired when it can be: control characters, spaces around separators, a garbled workspace folder. */
function healPath(raw: string, root: string | undefined): string {
  const fixed = repairControlChars(raw);
  if (!root) return fixed;
  const attempt = (text: string): string | null => {
    const full = path.resolve(root, text.replace(/^["']|["']$/g, '').replace(/^~(?=$|[\\/])/, HOME));
    if (fs.existsSync(/* turbopackIgnore: true */ full)) return text;
    const snapped = snapToWorkspace(full, root);
    return snapped ?? null;
  };
  const tidy = fixed.replace(/\s*([\\/])\s*/g, '$1').trim();
  return attempt(fixed) ?? attempt(tidy) ?? fixed;
}

/** Edit distance, capped: enough to tell "denebris-coder-test" from "tenebris-coder-test". */
function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

/**
 * Fix garbled copies of the workspace folder inside a command line (host_run): a TAB right after the parent folder
 * becomes "\t" again, and a made-up folder name there is swapped for the workspace when it looks like a garbled copy
 * of it (a few letters off, or followed by a folder that really is inside the workspace). Everything else is left alone.
 */
export function healCommandPaths(command: string, root: string | undefined): string {
  if (!root) return command;
  const base = path.resolve(root);
  const name = path.basename(base);
  const parent = path.dirname(base);
  if (!name || parent === base) return command;
  const esc = parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let out = command.replace(new RegExp(`(${esc})([\\x08-\\x0d])`, 'gi'), (_m, head: string, ch: string) => `${head}${CONTROL_ESCAPES[ch] ?? ''}`);
  out = out.replace(new RegExp(`(${esc}[\\\\/])([^\\\\/\\s;"'|&<>]{1,60})(?=[\\\\/]([^\\\\/\\s;"'|&<>]+))?`, 'gi'), (whole, head: string, seg: string, child?: string) => {
    if (sameName(seg, name) || fs.existsSync(/* turbopackIgnore: true */ path.join(parent, seg))) return whole;
    const childInside = child ? fs.existsSync(/* turbopackIgnore: true */ path.join(base, child)) : false;
    if (!childInside && editDistance(seg, name) > Math.max(3, Math.floor(name.length / 4))) return whole;
    return `${head}${name}`;
  });
  // Also snap typoed parent folders (Products vs Projects) and workspace names in absolute paths.
  out = out.replace(/(?:[A-Za-z]:[\\/][^\s"'`;&|<>]+)/g, (tok) => {
    const trail = tok.match(/[.,;:]+$/)?.[0] ?? '';
    const raw = trail ? tok.slice(0, -trail.length) : tok;
    const snapped = snapToWorkspace(raw, root);
    return snapped ? snapped + trail : tok;
  });
  return out;
}

/** Resolve a host path: relative ones use the workspace (or the user folder). Then apply the sandbox. */
function resolveHostPath(given: unknown, ctx: ToolContext, fallback?: string): string {
  const root = ctx.workspaceRoot;
  const raw = str(given) ? healPath(str(given), root) : '';
  if (!raw) {
    const base = fallback ?? root ?? HOME;
    return sandbox(path.resolve(base), ctx);
  }
  return sandbox(resolvePath(raw, root || HOME), ctx);
}

/** Why writing here needs approval, or null for an ordinary project spot. */
function writeRisk(file: string): string | null {
  if (isSystemPath(file)) return 'it is under C:\\Windows, Program Files or ProgramData';
  const temp = path.resolve(os.tmpdir());
  if (isInside(temp, file)) return null;
  if (!isInside(HOME, file)) return 'it is outside your user folder';
  const rel = path.relative(HOME, file).split(path.sep).map((s) => s.toLowerCase());
  if (rel[0] === 'appdata' || rel[0] === 'start menu' || rel[0]?.startsWith('ntuser')) return 'it is in app settings or startup files';
  return null;
}

// ------------------------------------------------------------------ approval

/** Ask, and wait for the answer. Returns the approved card, or a finished result when the answer was no. */
async function askFirst(ctx: ToolContext, title: string, detail: string[], what: string): Promise<{ view: ApprovalView } | { result: ToolResult }> {
  let view: ApprovalView = requestApproval(ctx, 'host_command', title, detail);
  ctx.progress?.({ summary: 'Waiting for your OK', approval: view });
  let shown = JSON.stringify(view);
  for (;;) {
    await sleep(POLL_MS);
    const now = currentApproval(view.id);
    if (!now) throw new Error('The request went missing.');
    view = now;
    const key = JSON.stringify(view);
    if (key !== shown) {
      shown = key;
      ctx.progress?.({ summary: view.status === 'pending' ? 'Waiting for your OK' : view.status, approval: view });
    }
    if (view.status !== 'pending') break;
  }
  if (view.status === 'expired') return { result: { output: `The user didn't answer within 10 minutes, so ${what} did not run. Nothing changed.`, summary: 'No answer, so nothing ran', approval: view } };
  if (view.status === 'denied') return { result: { output: `The user said no, so ${what} did not run. Nothing changed. Don't try the same thing again; do something else or ask what they would like.`, summary: 'You said no, so nothing ran', approval: view } };
  if (view.status !== 'approved') return { result: { output: `The request couldn't go ahead: ${view.note ?? 'unknown reason'}. ${what} did not run.`, summary: 'Couldn\u2019t run', approval: view } };
  return { view };
}

// ------------------------------------------------------------------ running things

interface Ran { code: number; text: string; timedOut: boolean }

function killTree(pid: number | undefined) {
  if (pid) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
}

function collect(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<Ran> {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const MAX = 400_000;
    let timedOut = false;
    child.stdout?.on('data', (d: Buffer) => { if (out.length < MAX) out += d.toString('utf8'); });
    child.stderr?.on('data', (d: Buffer) => { if (err.length < MAX) err += d.toString('utf8'); });
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
    const finish = (code: number, extra = '') => {
      clearTimeout(timer);
      // PowerShell wraps errors as CLIXML when its output is piped; keep just the readable text.
      const cleanErr = err.replace(/#< CLIXML[\s\S]*?(<\/Objs>|$)/g, (block) =>
        [...block.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"')).join(''),
      ).trim();
      const body = [out.trim(), cleanErr && (out.trim() ? `[errors]\n${cleanErr}` : cleanErr), extra].filter(Boolean).join('\n');
      resolve({ code, text: body, timedOut });
    };
    child.on('error', (e) => finish(-1, `Couldn't start: ${e.message}`));
    child.on('close', (code) => finish(code ?? -1));
  });
}

/** The output the model reads: scrubbed, with a long middle cut out. */
function shape(text: string, lineLevel: boolean): { text: string; cut: boolean } {
  let clean = scrubSecrets(text, lineLevel);
  const cut = clean.length > OUTPUT_CAP;
  if (cut) clean = `${clean.slice(0, 6_500)}\n…(${clean.length - 11_500} characters cut)…\n${clean.slice(-5_000)}`;
  return { text: clean || '(no output)', cut };
}

function resultOf(ran: Ran, lineLevel: boolean): { output: string; summary: string; failed: boolean } {
  const { text } = shape(ran.text, lineLevel);
  if (ran.timedOut) return { output: `The command ran too long and was stopped.\n${text}`, summary: 'Timed out', failed: true };
  return { output: `Exit code ${ran.code}\n${text}`, summary: ran.code === 0 ? 'Done' : `Exit code ${ran.code}`, failed: ran.code !== 0 };
}

function powershell(command: string, cwd: string, timeoutS: number): Promise<Ran> {
  // Run from a temporary script file: it avoids command-line quoting and size limits, and stops PowerShell
  // echoing the command back into its error output. The file is removed afterwards.
  const script =
    "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8\n" +
    `${command}\n` +
    'if ($?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } } else { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }\n';
  const dir = path.join(os.tmpdir(), 'umbra-host-run');
  fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
  const file = path.join(dir, `${crypto.randomUUID()}.ps1`);
  fs.writeFileSync(/* turbopackIgnore: true */ file, `\uFEFF${script}`, 'utf8');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
    cwd,
    env: cleanEnv() as NodeJS.ProcessEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return collect(child, timeoutS * 1000).finally(() => {
    try { fs.unlinkSync(/* turbopackIgnore: true */ file); } catch {}
  });
}
function git(args: string[], cwd: string, timeoutS = 120): Promise<Ran> {
  const child = spawn('git', args, { cwd, env: cleanEnv() as NodeJS.ProcessEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return collect(child, timeoutS * 1000);
}

/** A working folder for a command: given, or the user folder. */
function workDir(given: unknown, ctx: ToolContext): string {
  const dir = resolveHostPath(given, ctx, ctx.workspaceRoot || HOME);
  if (!fs.existsSync(/* turbopackIgnore: true */ dir) || !fs.statSync(/* turbopackIgnore: true */ dir).isDirectory()) throw new Error(fs.existsSync(/* turbopackIgnore: true */ dir) ? `"${dir}" is a file, not a folder.` : missingPathMessage(dir));
  return dir;
}

// ------------------------------------------------------------------ host_run

/** A command with the leading `cd folder;` and a trailing `2>&1` taken off, so we can recognise typecheck/test. */
function coreCommand(command: string): string {
  return command.replace(/^\s*cd\s+[^;]+;\s*/i, '').replace(/\s+2>&1\s*$/i, '').replace(/\s+/g, ' ').trim();
}

function isTypecheckCommand(command: string): boolean {
  return /^(?:npm\s+run\s+typecheck(?:\s+--silent)?|npx\s+tsc\b|tsc\b)/i.test(coreCommand(command));
}

function isLookCommand(command: string): boolean {
  if (isTypecheckCommand(command)) return true;
  return /^(?:npm\s+run\s+test(?:\s+--silent)?|npx\s+(?:vitest|jest)\b|node\s+--test\b)/i.test(coreCommand(command));
}

/** How many times this run has seen the same typecheck errors in a row. */
const typecheckRepeats = new Map<string, { sig: string; count: number }>();

function rememberTypecheck(runId: string | undefined, sig: string): number {
  if (!runId || !sig) return 1;
  const prev = typecheckRepeats.get(runId);
  if (prev && prev.sig === sig) {
    prev.count += 1;
    return prev.count;
  }
  if (typecheckRepeats.size >= 50) typecheckRepeats.delete(typecheckRepeats.keys().next().value as string);
  typecheckRepeats.set(runId, { sig, count: 1 });
  return 1;
}

const hostRun: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_run',
      description:
        'Run a Windows PowerShell 5.1 command on the real Raider PC (not a virtual machine). Give cwd (the project folder) so it runs there. Use it for builds, tests, git grep, npm scripts and the like. ' +
        'Safe commands run straight away. Risky ones (deleting or moving files, killing processes, installs, registry, network or user changes, anything elevated, shutdown) ' +
        'make the user an Approve / Deny card first and run only if they approve. git reset --hard, push --force, clean -fd, and checkout of others\' work are refused outright (never sent for approval). Use the file tools to edit files, not commands. Commands that touch .env files, keys or the environment are refused. ' +
        'No keyboard input is possible, so pass -y or --yes style flags. PowerShell 5.1: no ??, use -LiteralPath, join commands with ; not &&.',
      parameters: params(
        {
          command: { type: 'string', description: 'The PowerShell command to run.' },
          cwd: { type: 'string', description: 'Folder to run in. Default: the workspace root if one was set, otherwise the user folder.' },
          timeout_seconds: { type: 'number', description: `Stop it after this many seconds. Default ${DEFAULT_TIMEOUT_S}, up to ${MAX_TIMEOUT_S}.` },
        },
        ['command'],
      ),
    },
  },
  label: (a) => `Running ${clipText(str(a.command).replace(/\s+/g, ' '), 70)}`,
  run: async (a, ctx) => {
    const command = healCommandPaths(typeof a.command === 'string' ? a.command.trim() : '', ctx.workspaceRoot);
    if (!command) throw new Error('The command was empty.');
    if (command.length > COMMAND_CHAR_LIMIT) throw new Error(`The command is too long (${command.length} characters; keep it under ${COMMAND_CHAR_LIMIT}). Write a script with host_write and run that.`);
    const refused = secretCommandReason(command);
    if (refused) throw new Error(`Refused: that command touches ${refused}. Secrets are never read or shown, so it was not run.`);
    const banned = refusedGitCommandReason(command);
    if (banned) throw new Error(`Refused: ${banned}`);
    const cwd = workDir(a.cwd, ctx);
    const timeoutS = Math.min(MAX_TIMEOUT_S, Math.max(5, Number(a.timeout_seconds) || DEFAULT_TIMEOUT_S));
    const reasons = commandRisks(command);
    if (isSystemPath(cwd)) reasons.push('it runs inside C:\\Windows, Program Files or ProgramData');

    let approval: ApprovalView | undefined;
    if (reasons.length) {
      const asked = await askFirst(
        ctx,
        'Run this command on the Raider?',
        [
          `Command: ${clipText(command, DETAIL_LINE)}`,
          `Folder: ${cwd}`,
          `Why it needs your OK: ${reasons.join('; ')}.`,
          'It runs as you on the real PC, not in a virtual machine.',
        ],
        'the command',
      );
      if ('result' in asked) return asked.result;
      approval = setApprovalOutcome(asked.view.id, 'running', 'Running the command…') ?? asked.view;
      ctx.progress?.({ summary: 'Running', approval });
    }
    if (isTypecheckCommand(command)) {
      const root = ctx.workspaceRoot && isInsideWorkspace(ctx.workspaceRoot, cwd)
        ? (findGitRoot(cwd, ctx.workspaceRoot) ?? cwd)
        : cwd;
      ctx.progress?.({ summary: 'Typechecking…' });
      const tc = await repoTypecheck(root, timeoutS * 1000);
      if (approval) approval = setApprovalOutcome(approval.id, tc.timedOut || !tc.clean ? 'failed' : 'done', tc.clean ? 'Done' : 'Exit code 1') ?? approval;
      if (tc.timedOut) {
        return { output: 'The typecheck ran too long and was stopped.', summary: 'Timed out', ...(approval ? { approval } : {}) };
      }
      if (!tc.ran) {
        return { output: 'This repo has no typecheck script in package.json, so nothing ran.', summary: 'No typecheck script', ...(approval ? { approval } : {}) };
      }
      if (tc.clean) {
        const reuse = tc.cachedAgeS != null && tc.cachedAgeS > 0
          ? ` (reused the result from ${tc.cachedAgeS}s ago; nothing in the repo has changed, so it was not run again)`
          : '';
        return { output: `Exit code 0\nTypecheck: clean.${reuse}`, summary: approval ? 'Approved, then: Done' : 'Done', ...(approval ? { approval } : {}) };
      }
      const errors = parseTscErrors(tc.errors.join('\n'));
      const diagnosis = diagnoseTypecheck(root, errors) || tc.errors.join('\n') || 'Typecheck failed, but no TS error lines were parsed.';
      const sig = typecheckSignature(errors);
      const repeats = rememberTypecheck(ctx.runId, sig);
      let extra = '';
      let halt: string | undefined;
      if (repeats === 2) {
        extra = '\n\nThis is the same set of errors as the last typecheck in this run. Read the files at the error lines and the imported modules (host_read) before editing again. Do not re-run typecheck until you have changed a file.';
      }
      if (repeats >= 3) {
        const short = sig.split('\n').slice(0, 5).join('; ');
        if (ctx.workspaceRoot) addLesson(ctx.workspaceRoot, `Typecheck stuck (${repeats} times) on: ${short.slice(0, 300)}. Stop and report; do not keep rewriting the same imports. Read each module's real exports first.`);
        extra = `\n\nStopped: the same typecheck errors have come back ${repeats} times with no progress. A lesson was saved. Stop this item and report what is still wrong; do not keep editing the same imports.`;
        halt = 'same typecheck errors 3 times';
      }
      return {
        output: `Exit code 1\n${diagnosis}${extra}`,
        summary: approval ? `Approved, then: ${tc.count} type error${tc.count === 1 ? '' : 's'}` : `${tc.count} type error${tc.count === 1 ? '' : 's'}`,
        ...(approval ? { approval } : {}),
        ...(halt ? { halt } : {}),
      };
    }
    if (ctx.workspaceRoot && !isLookCommand(command)) bumpWorkEpoch(ctx.workspaceRoot);
    const ran = await powershell(command, cwd, timeoutS);
    const done = resultOf(ran, true);
    if (approval) approval = setApprovalOutcome(approval.id, done.failed ? 'failed' : 'done', done.summary) ?? approval;
    return { output: done.output, summary: approval ? `Approved, then: ${done.summary}` : done.summary, ...(approval ? { approval } : {}) };
  },
};

// ------------------------------------------------------------------ host_read / host_list

/** Per run: files read, by mtime and range, so an unchanged reread gets a reminder instead of the text again. */
const readCache = new Map<string, Map<string, { mtime: number; ranges: Map<string, number>; reminded: Set<string>; count: number }>>();

const hostRead: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_read',
      description:
        'Read a text file on the Raider, with line numbers. Read only what you need: pass start_line/end_line for a range, or symbol for one function, class, type or const (its whole block). ' +
        'Long files come in pages: pass start_line to continue. Rereading an unchanged file gives a short reminder instead of the text. Files that may hold passwords or keys (.env, .pem, ssh keys) are refused.',
      parameters: params(
        {
          path: { type: 'string', description: 'Full path, e.g. "C:\\Users\\gdebo\\Projects\\project-tenebris\\package.json", or relative to the workspace.' },
          start_line: { type: 'number', description: 'First line to show (default 1).' },
          end_line: { type: 'number', description: 'Last line to show (default: as many as fit).' },
          symbol: { type: 'string', description: 'Name of a function, class, type, interface or const: shows just its definition block.' },
        },
        ['path'],
      ),
    },
  },
  label: (a) => `Reading ${clipText(str(a.path), 60)}${str(a.symbol) ? ` (${clipText(str(a.symbol), 30)})` : ''}`,
  run: async (a, ctx) => {
    const file = resolveHostPath(a.path, ctx);
    if (!fs.existsSync(/* turbopackIgnore: true */ file)) throw new Error(missingPathMessage(file));
    const stat = fs.statSync(/* turbopackIgnore: true */ file);
    if (stat.isDirectory()) throw new Error('That is a folder; use host_list or host_search.');
    if (stat.size > FILE_BYTE_LIMIT) throw new Error('That file is too big to read. Use host_search to find the part you need, then read a range.');
    const buffer = fs.readFileSync(/* turbopackIgnore: true */ file);
    if (buffer.subarray(0, 8000).includes(0)) throw new Error('That isn\u2019t a text file.');
    const text = buffer.toString('utf8').replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const startArg = a.start_line ?? a.startLine;
    const endArg = a.end_line ?? a.endLine;
    let from = Math.max(1, Math.floor(Number(startArg) || 1));
    let wanted = Number(endArg) ? Math.min(lines.length, Math.floor(Number(endArg))) : lines.length;
    const symbol = str(a.symbol);
    if (symbol) {
      const block = symbolBlock(text, symbol);
      if (!block) throw new Error(`No definition of "${symbol}" found in ${file}. Try host_definition to search the whole repo.`);
      [from, wanted] = block;
    }
    const rangeKey = `${from}-${symbol || Number(endArg) ? wanted : 'end'}`;

    if (ctx.runId) {
      let byFile = readCache.get(ctx.runId);
      if (!byFile) {
        if (readCache.size >= 50) readCache.delete(readCache.keys().next().value as string);
        byFile = new Map();
        readCache.set(ctx.runId, byFile);
      }
      const prev = byFile.get(file);
      const same = prev && prev.mtime === stat.mtimeMs ? prev : undefined;
      if (same?.ranges.has(rangeKey) && !same.reminded.has(rangeKey)) {
        // The first identical reread gets a reminder; asking a second time gets the text (it may have been shortened away).
        same.reminded.add(rangeKey);
        const n = same.ranges.get(rangeKey);
        const names = exportsOf(text).slice(0, 15);
        return {
          output:
            `${file} is unchanged since your read #${n} of it in this run (lines ${rangeKey.replace('end', String(lines.length))} of ${lines.length}).` +
            `${names.length ? ` Exports: ${names.join(', ')}.` : ''} Use what you already have, or ask for a different range or a symbol. ` +
            'If that text was shortened out of your context, ask for the same range once more to get it again.',
          summary: `Unchanged since read #${n}: ${path.basename(file)}`,
        };
      }
      const entry = same ?? { mtime: stat.mtimeMs, ranges: new Map<string, number>(), reminded: new Set<string>(), count: prev?.count ?? 0 };
      entry.count += 1;
      entry.ranges.set(rangeKey, entry.count);
      entry.reminded.delete(rangeKey);
      byFile.set(file, entry);
    }

    const out: string[] = [];
    let chars = 0;
    let last = from - 1;
    for (let n = from; n <= wanted; n++) {
      const line = `${n}: ${lines[n - 1]}`;
      if (chars + line.length > READ_CHAR_LIMIT && out.length) break;
      out.push(line);
      chars += line.length + 1;
      last = n;
    }
    const more = last < wanted ? `\n…(lines ${last + 1}-${wanted} not shown; call again with start_line ${last + 1})` : last < lines.length && !symbol && !Number(endArg) ? `\n…(lines ${last + 1}-${lines.length} not shown; call again with start_line ${last + 1})` : '';
    return {
      output: `${file} (${lines.length} lines${symbol ? `, ${symbol}` : ''}):\n${scrubSecrets(out.join('\n'))}${more}${COPY_HINT}`,
      summary: `Read ${path.basename(file)}, lines ${from}-${last}${symbol ? ` (${symbol})` : ''}`,
    };
  },
};
const hostList: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_list',
      description: 'List the files and folders in a folder on the Raider. Folders end with "/". Files that may hold secrets are not listed.',
      parameters: params({ path: { type: 'string', description: 'Folder path. Default: the workspace root if one was set, otherwise the user folder.' } }, []),
    },
  },
  label: (a) => `Looking in ${clipText(str(a.path) || 'the user folder', 70)}`,
  run: async (a, ctx) => {
    const dir = resolveHostPath(a.path, ctx, ctx.workspaceRoot || HOME);
    if (!fs.existsSync(/* turbopackIgnore: true */ dir)) throw new Error(missingPathMessage(dir));
    if (!fs.statSync(/* turbopackIgnore: true */ dir).isDirectory()) throw new Error('That is a file; use host_read.');
    const all = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
    const entries = all
      .filter((e) => !isSecretPath(e.name))
      .sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    const hidden = all.length - entries.length;
    const lines = entries.slice(0, LIST_LIMIT).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    if (entries.length > LIST_LIMIT) lines.push(`…and ${entries.length - LIST_LIMIT} more`);
    if (hidden) lines.push(`(${hidden} secret-looking item${hidden === 1 ? '' : 's'} not listed)`);
    return { output: `${dir}:\n${lines.join('\n') || '(empty folder)'}`, summary: `${entries.length} item${entries.length === 1 ? '' : 's'} in ${path.basename(dir) || dir}` };
  },
};

// ------------------------------------------------------------------ host_write / host_edit

/** Keep the file as it was, so a bad write can be undone by hand. */
function keepOld(file: string): void {
  try {
    if (!fs.existsSync(/* turbopackIgnore: true */ file) || !fs.statSync(/* turbopackIgnore: true */ file).isFile()) return;
    const dir = path.join(os.tmpdir(), 'umbra-host-undo');
    fs.mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true });
    fs.copyFileSync(/* turbopackIgnore: true */ file, path.join(dir, `${Date.now()}-${path.basename(file)}`));
  } catch {}
}

/** Write after the path checks, asking first when the spot isn't an ordinary project folder. */
async function guardedWrite(ctx: ToolContext, file: string, newText: string, what: string): Promise<ToolResult | null> {
  if (file.split(path.sep).includes('.git')) throw new Error('The .git folder is off limits. Use host_git instead.');
  const risk = writeRisk(file);
  if (!risk) return null;
  const asked = await askFirst(
    ctx,
    `${what} outside the project folders?`,
    [`File: ${file}`, `Why it needs your OK: ${risk}.`, `New text (start): ${clipText(scrubSecrets(newText).replace(/\s+/g, ' '), 300)}`],
    'the file change',
  );
  if ('result' in asked) return asked.result;
  return { output: '', summary: 'approved', approval: asked.view };
}

const hostWrite: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_write',
      description:
        'Create or overwrite a whole text file on the Raider with the content you give. For a small change to an existing file use host_edit instead. ' +
        'Writes in the user folder run straight away; writes elsewhere (outside the user folder, C:\\Windows, Program Files) wait for the user\u2019s OK. Never write .env files or keys. ' +
        'In a workspace you may create and update .umbra/PROJECT.md (Coder project memory) without asking first.',
      parameters: params({ path: { type: 'string', description: 'Full path of the file.' }, content: { type: 'string', description: 'The complete new text of the file.' } }, ['path', 'content']),
    },
  },
  label: (a) => `Writing ${clipText(str(a.path), 70)}`,
  run: async (a, ctx) => {
    const file = resolveHostPath(a.path, ctx);
    const content = typeof a.content === 'string' ? a.content : '';
    if (content.length > WRITE_CHAR_LIMIT) throw new Error('That is too much text for one write.');
    const asked = await guardedWrite(ctx, file, content, 'Write a file');
    if (asked && !asked.approval?.status.startsWith('approved')) return asked;
    const existed = fs.existsSync(/* turbopackIgnore: true */ file);
    keepOld(file);
    fs.mkdirSync(/* turbopackIgnore: true */ path.dirname(file), { recursive: true });
    fs.writeFileSync(/* turbopackIgnore: true */ file, content, 'utf8');
    const approval = asked?.approval ? setApprovalOutcome(asked.approval.id, 'done', 'Written') ?? asked.approval : undefined;
    return { output: `${existed ? 'Overwrote' : 'Created'} ${file} (${content.length} characters).`, summary: `${existed ? 'Overwrote' : 'Created'} ${path.basename(file)}`, ...(approval ? { approval } : {}) };
  },
};

const hostEdit: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_edit',
      description:
        'Change part of an existing text file on the Raider: replace one piece of text with another. "find" must be copied exactly from host_read (without the line numbers) and appear once. Runs straight away in the user folder; elsewhere it waits for the user\u2019s OK.',
      parameters: params(
        {
          path: { type: 'string', description: 'Full path of the file.' },
          find: { type: 'string', description: 'The exact text to replace (include enough lines that it appears once).' },
          replace: { type: 'string', description: 'The new text.' },
        },
        ['path', 'find', 'replace'],
      ),
    },
  },
  label: (a) => `Editing ${clipText(str(a.path), 70)}`,
  run: async (a, ctx) => {
    const file = resolveHostPath(a.path, ctx);
    if (!fs.existsSync(/* turbopackIgnore: true */ file) || !fs.statSync(/* turbopackIgnore: true */ file).isFile()) { const near = closestPath(file); throw new Error(`That file doesn\u2019t exist.${near ? ` Did you mean "${near}"?` : ''} Use host_write to create it.`); }
    if (fs.statSync(/* turbopackIgnore: true */ file).size > FILE_BYTE_LIMIT) throw new Error('That file is too big to edit.');
    const raw = fs.readFileSync(/* turbopackIgnore: true */ file, 'utf8');
    const crlf = raw.includes('\r\n');
    const before = raw.replace(/\r\n/g, '\n');
    const found = locate(before, typeof a.find === 'string' ? a.find.replace(/\r\n/g, '\n') : '');
    const replace = (typeof a.replace === 'string' ? a.replace : '').replace(/\r\n/g, '\n');
    if (found.count === 0) throw new Error('The find text isn\u2019t in the file. Read the file again and copy the text exactly.');
    if (found.count > 1) throw new Error(`The find text appears ${found.count} times. Include more surrounding lines so it appears once.`);
    if (found.match === replace) throw new Error('The new text is the same as the old text.');
    const after = before.replace(found.match, () => replace);
    const asked = await guardedWrite(ctx, file, replace, 'Edit a file');
    if (asked && !asked.approval?.status.startsWith('approved')) return asked;
    keepOld(file);
    fs.writeFileSync(/* turbopackIgnore: true */ file, crlf ? after.replace(/\n/g, '\r\n') : after, 'utf8');
    const approval = asked?.approval ? setApprovalOutcome(asked.approval.id, 'done', 'Edited') ?? asked.approval : undefined;
    return { output: `Edited ${file}.`, summary: `Edited ${path.basename(file)}`, ...(approval ? { approval } : {}) };
  },
};

// ------------------------------------------------------------------ host_git

/** Split a git command line into arguments, keeping "quoted text" together. No shell is involved. */
function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : (m[2] ?? m[3]));
  return out;
}

const SAFE_GIT = new Set(['status', 'diff', 'log', 'show', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'describe', 'shortlog', 'grep', 'cat-file', 'show-ref', 'whatchanged', 'fetch', 'pull', 'add', 'commit', 'switch', 'checkout', 'branch', 'tag', 'stash', 'remote', 'config', 'reset', 'restore', 'diff-tree', 'merge-base', 'count-objects', 'for-each-ref', 'init', 'name-rev', 'version', 'help']);

/** Paths under .umbra/ are project memory, never staged in an item commit. */
function isUmbraPath(p: string): boolean {
  const n = p.replace(/\\/g, '/').replace(/^\.\//, '');
  return n === '.umbra' || n.startsWith('.umbra/');
}

function stagedNames(repo: string): string[] {
  const r = spawnSync('git', ['-C', repo, 'diff', '--cached', '--name-only'], { encoding: 'utf8', windowsHide: true });
  return (r.stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/** Unstage any .umbra/ paths so item commits never include project memory. Returns the names that were dropped. */
function unstageUmbra(repo: string): string[] {
  const staged = stagedNames(repo).filter(isUmbraPath);
  if (!staged.length) return [];
  spawnSync('git', ['-C', repo, 'restore', '--staged', '--', ...staged], { encoding: 'utf8', windowsHide: true });
  return staged;
}

/**
 * Path-limited index unstaging only: `git reset HEAD <paths>` or `git restore --staged <paths>`,
 * with no --hard/--soft/--mixed and no commit ref other than HEAD. These do not need approval.
 */
export function isSafePathUnstage(args: string[]): boolean {
  const tokens = args.filter((a) => a !== '--');
  const flags = tokens.filter((a) => a.startsWith('-') && a !== '--');
  const positional = tokens.filter((a, i) => !a.startsWith('-') && tokens[i - 1] !== '-C' && tokens[i - 1] !== '--source' && !String(tokens[i - 1] ?? '').startsWith('--source='));
  const sub = positional[0] ?? '';
  const dangerous = flags.some((f) => ['--hard', '--soft', '--mixed', '--merge', '--keep', '--intent-to-add', '--patch', '-p', '--worktree', '--overlay', '--ours', '--theirs'].includes(f.split('=')[0]));
  if (dangerous) return false;
  if (sub === 'restore') {
    if (!flags.some((f) => f === '--staged' || f.startsWith('--staged='))) return false;
    const source = flags.find((f) => f === '--source' || f.startsWith('--source='));
    if (source && source !== '--source=HEAD' && !(source === '--source' && positional[1] === 'HEAD')) return false;
    const files = positional.slice(1).filter((p) => p !== 'HEAD');
    return files.length > 0;
  }
  if (sub === 'reset') {
    const rest = positional.slice(1);
    if (!rest.length) return false;
    if (rest[0] !== 'HEAD') {
      // implicit HEAD plus paths is ok; a different ref is not
      if (/^(HEAD([~^@]|\d)|[0-9a-f]{7,40}|refs\/|origin\/)/i.test(rest[0])) return false;
    }
    const files = rest[0] === 'HEAD' ? rest.slice(1) : rest;
    return files.length > 0;
  }
  return false;
}

/** Pull `git <args>` invocations out of a shell command (split on ; | &). */
function gitInvocations(command: string): string[][] {
  const out: string[][] = [];
  for (const chunk of command.split(/[;|&\n]/)) {
    const m = /(?:^|[\s])git\s+(.+)$/i.exec(chunk.trim());
    if (m) out.push(splitArgs(m[1].replace(/^\s*git\s+/i, '')));
  }
  return out;
}

/**
 * Commands that must never run, even with approval: reset --hard, push --force, clean -fd,
 * and checkout of others' work. To undo this run's edits, use .umbra/rollback/<runId>/ or
 * git restore on the specific files changed this run.
 */
export function gitForbidden(args: string[], repo: string): string | null {
  const flags = args.filter((a) => a.startsWith('-'));
  const sub = args.find((a) => !a.startsWith('-') && args[args.indexOf(a) - 1] !== '-C') ?? '';
  const has = (...names: string[]) => flags.some((f) => names.includes(f.split('=')[0]));
  const files = args.filter((a, i) => !a.startsWith('-') && a !== sub && a !== '--' && args[i - 1] !== '-C' && args[i - 1] !== '--source' && !String(args[i - 1] ?? '').startsWith('--source='));
  if (sub === 'reset' && has('--hard')) {
    return 'git reset --hard is never allowed. To undo your own edits, use the copies in .umbra/rollback/<runId>/ or git restore on the specific files you changed this run.';
  }
  if (sub === 'push' && has('--force', '--force-with-lease', '-f')) {
    return 'git push --force is never allowed.';
  }
  if (sub === 'clean') {
    return 'git clean (including clean -fd) is never allowed. To undo your own edits, use .umbra/rollback/<runId>/ or git restore on the specific files you changed this run.';
  }
  if (sub === 'checkout' && !has('-b', '-B', '--orphan')) {
    return "git checkout of existing branches or others' work is never allowed. Start a new branch with checkout -b, or undo your own edits with git restore on the specific files you changed this run.";
  }
  if (sub === 'restore') {
    if (!files.length) return 'git restore without specific files is never allowed. Name the files you changed this run.';
    const mine = new Set(changedFiles(repo).map((f) => f.replace(/\\/g, '/')));
    const norm = (f: string) => f.replace(/\\/g, '/').replace(/^\.\//, '');
    const foreign = files.filter((f) => !mine.has(norm(f)));
    if (foreign.length) {
      return `git restore is only allowed on files you changed this run. Not yours: ${foreign.join(', ')}. Use the copies in .umbra/rollback/ if you need them.`;
    }
  }
  if (sub === 'add' && args.some((a) => a === '-A' || a === '--all' || a === '.' || a === '*')) {
    return 'Do not git add -A or git add . — stage only the files you changed for this item, and never stage .umbra/.';
  }
  return null;
}

/** Why this git command needs approval (empty: it runs straight away). */
export function gitRisks(args: string[]): string[] {
  if (isSafePathUnstage(args)) return [];
  const reasons: string[] = [];
  const flags = args.filter((a) => a.startsWith('-'));
  const sub = args.find((a) => !a.startsWith('-') && args[args.indexOf(a) - 1] !== '-C') ?? '';
  const has = (...names: string[]) => flags.some((f) => names.includes(f.split('=')[0]));
  if (!SAFE_GIT.has(sub)) reasons.push(`git ${sub || '(unknown)'} publishes, discards or rewrites work`);
  if (args.some((a) => a === '-c' || a.startsWith('--config-env') || a === '--exec-path' || a.startsWith('--git-dir') || a.startsWith('--work-tree'))) reasons.push('it changes git\u2019s own settings for this command');
  if (sub === 'branch' || sub === 'tag') {
    if (has('-d', '-D', '-m', '-M', '--delete', '--move', '-f', '--force', '-c', '-C')) reasons.push('it deletes, moves or overwrites a branch or tag');
  }
  if (has('--force', '--force-with-lease', '-f', '--hard', '--merge', '--keep', '--no-verify', '--amend', '--prune', '--mirror') && sub !== 'branch' && sub !== 'tag') {
    // -f on `git add` is "ignored files too"; the rest are the risky meaning everywhere.
    if (!(sub === 'add' && has('-f') && !has('--force'))) reasons.push('a forced, deleting or history-rewriting option');
  }
  if (sub === 'checkout' && !has('-b', '-B', '--orphan')) reasons.push('git checkout can throw away uncommitted changes (switch branches with git switch)');
  // restore of this run's files is allowed (gitForbidden blocks anything else); staged-only restore is always safe.
  if (sub === 'stash' && ['drop', 'clear', 'pop'].some((s) => args.includes(s))) reasons.push('it drops a stash');
  if (sub === 'config' && (has('--unset', '--unset-all', '--add', '--replace-all', '--edit', '-e', '--remove-section', '--rename-section') || args.filter((x) => !x.startsWith('-')).length > 2)) reasons.push('it changes git settings');
  if (sub === 'remote' && args.some((a) => ['add', 'remove', 'rm', 'rename', 'set-url', 'prune'].includes(a))) reasons.push('it changes remotes');
  if (sub === 'pull' && has('--rebase')) reasons.push('it rewrites local history');
  if (sub === 'branch' && args.filter((a) => !a.startsWith('-') && a !== 'branch').length > 2) reasons.push('it moves or copies branches');
  return [...new Set(reasons)];
}

const hostGit: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_git',
      description:
        'Run a git command in a repo folder on the Raider, e.g. args "status", "diff --stat", "log --oneline -10", "add src/app.ts", "commit -m \\"Fix the bug\\"", "checkout -b fix-bug". ' +
        'status, diff, log, add, commit, branch, switch, fetch and pull run straight away. Prefer relative paths from the workspace. Stage only the files you changed for the item \u2014 never git add -A, and never stage .umbra/. ' +
        'Do not commit only memory files; if an item is already done, verify each Done-when and reply ITEM ALREADY DONE. ' +
        'git reset --hard, push --force, clean -fd, and checkout of others\' work are refused. To undo your own edits, use .umbra/rollback/<runId>/ or git restore on the specific files you changed this run. ' +
        'push, rebase, merge, force options and anything that discards or publishes work wait for the user\u2019s OK. ' +
        'A commit is refused if the staged changes contain a token, key or password. Do not commit or push unless the user asked you to.',
      parameters: params(
        {
          repo: { type: 'string', description: 'The repo folder, absolute or relative to the workspace. Default: the workspace root if one was set.' },
          args: { type: 'string', description: 'Everything after "git", e.g. "status" or "commit -m \\"message\\"".' },
        },
        ['args'],
      ),
    },
  },
  label: (a) => `git ${clipText(str(a.args), 60)}`,
  run: async (a, ctx) => {
    const repo = workDir(a.repo, ctx);
    let args = splitArgs(typeof a.args === 'string' ? a.args.replace(/^\s*git\s+/i, '') : '');
    if (!args.length) throw new Error('Say what git should do, e.g. args "status".');
    if (args.some((x) => isSecretPath(x.replace(/^.*:/, '')))) throw new Error('Refused: that git command names a file that may hold passwords or keys.');
    const sub = args.find((x) => !x.startsWith('-')) ?? '';
    if (sub === 'credential' || sub === 'credential-store' || sub === 'credential-manager') throw new Error('Refused: git credentials are never touched.');
    const autoUnstaged = unstageUmbra(repo);
    const forbidden = gitForbidden(args, repo);
    if (forbidden) throw new Error(`Refused: ${forbidden}`);
    if (sub === 'add') {
      const dropped = args.filter((x) => !x.startsWith('-') && x !== 'add' && isUmbraPath(x));
      if (dropped.length) {
        args = args.filter((x) => !isUmbraPath(x));
        if (!args.some((x) => !x.startsWith('-') && x !== 'add')) {
          throw new Error('Refused: .umbra/ is kept out of item commits. Stage only the source files you changed for this item. If the item is already done, verify each Done-when, write a short note, mark it done in PROJECT.md, and reply ITEM ALREADY DONE.');
        }
      }
    }
    if (sub === 'commit') {
      const staged = stagedNames(repo);
      const memory = staged.filter(isUmbraPath);
      const real = staged.filter((f) => !isUmbraPath(f));
      if (memory.length) {
        spawnSync('git', ['-C', repo, 'restore', '--staged', '--', ...memory], { encoding: 'utf8', windowsHide: true });
      }
      if (!real.length) {
        throw new Error('Refused: that commit would only include memory files (.umbra/). Do not commit only PROJECT.md or MAP.md. If the item\'s Done-when is already met, verify each criterion, write a short note, mark it done in PROJECT.md, and reply ITEM ALREADY DONE.');
      }
    }
    const reasons = gitRisks(args);

    let approval: ApprovalView | undefined;
    if (reasons.length) {
      const asked = await askFirst(
        ctx,
        'Run this git command on the Raider?',
        [`Command: git ${clipText(args.map((x) => (/\s/.test(x) ? `"${x}"` : x)).join(' '), DETAIL_LINE)}`, `Repo: ${repo}`, `Why it needs your OK: ${reasons.join('; ')}.`, 'It runs as you on the real PC.'],
        'the git command',
      );
      if ('result' in asked) return asked.result;
      approval = setApprovalOutcome(asked.view.id, 'running', 'Running git…') ?? asked.view;
      ctx.progress?.({ summary: 'Running', approval });
    }

    if (sub === 'commit') {
      // Never commit a token or key (staged changes, plus tracked changes when -a is used).
      const scans = [['diff', '--cached']];
      if (args.some((x) => x === '-a' || x === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(x))) scans.push(['diff', 'HEAD']);
      for (const scan of scans) {
        const diff = await git(scan, repo, 60);
        if (/ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|crsr_[A-Za-z0-9]{10,}|PRIVATE KEY-----/.test(diff.text)) {
          throw new Error('Refused: the changes to commit contain what looks like a token, key or private key. Remove it first. Nothing was committed.');
        }
      }
    }

    // Coder workspaces: a commit needs a clean typecheck; tests and a quick review are reported with it.
    let precommit = '';
    if (sub === 'commit' && ctx.workspaceRoot) {
      const root = findGitRoot(repo, ctx.workspaceRoot) ?? repo;
      ctx.progress?.({ summary: 'Checking the typecheck before committing…' });
      const tc = await repoTypecheck(root);
      if (tc.ran && !tc.timedOut && !tc.clean) {
        throw new Error(`Refused: the typecheck isn\u2019t clean (${tc.count} error${tc.count === 1 ? '' : 's'}), so nothing was committed. Fix these first:\n${scrubSecrets(tc.errors.slice(0, 20).join('\n'))}`);
      }
      const notes: string[] = [tc.ran ? (tc.timedOut ? 'Typecheck: timed out, not checked.' : 'Typecheck: clean.') : ''];
      const allFlag = args.some((x) => x === '-a' || x === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(x));
      const touched = allFlag ? [...new Set([...changedFiles(root, true), ...changedFiles(root)])] : changedFiles(root, true);
      ctx.progress?.({ summary: 'Running tests…' });
      const full = await runTests(root, null, 60_000);
      if (full.ran && !full.timedOut) notes.push(`Tests: ${full.summary}.${full.ok ? '' : `\n${full.output}`}`);
      else {
        const rel = await runTests(root, relatedTests(root, touched), 120_000);
        notes.push(`Tests: ${full.timedOut ? 'the full suite takes over 60s, so only related tests ran: ' : ''}${rel.summary}.${rel.ok ? '' : `\n${rel.output}`}`);
      }
      ctx.progress?.({ summary: 'Quick review of the changes…' });
      notes.push(await reviewDiff(repo, allFlag));
      precommit = `\n\nBefore the commit:\n${scrubSecrets(notes.filter(Boolean).join('\n'))}`;
    }

    const ran = await git(args, repo, MAX_TIMEOUT_S);
    if (sub === 'add' && ran.code === 0) autoUnstaged.push(...unstageUmbra(repo));
    if (sub === 'commit' && ran.code === 0 && ctx.workspaceRoot) refreshRepoMap(ctx.workspaceRoot);
    const done = resultOf(ran, false);
    if (approval) approval = setApprovalOutcome(approval.id, done.failed ? 'failed' : 'done', done.summary) ?? approval;
    const memoryNote = autoUnstaged.length
      ? `\n(.umbra/ is kept out of item commits; unstaged: ${[...new Set(autoUnstaged)].join(', ')}.)`
      : '';
    return { output: done.output + precommit + memoryNote, summary: approval ? `Approved, then: ${done.summary}` : done.summary, ...(approval ? { approval } : {}) };
  },
};

// ------------------------------------------------------------------ host_search

const SEARCH_LIMIT = 80;
const SEARCH_CHAR_LIMIT = 8_000;
const SEARCH_SKIP = /[\\/](node_modules|\.git|\.next|dist|build|out|coverage|target)[\\/]/i;

function findGitRoot(start: string, stopAt?: string): string | null {
  let dir = fs.statSync(/* turbopackIgnore: true */ start).isDirectory() ? start : path.dirname(start);
  const stop = stopAt ? path.resolve(stopAt) : undefined;
  for (;;) {
    if (fs.existsSync(/* turbopackIgnore: true */ path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    if (stop && !isInsideWorkspace(stop, parent) && parent !== stop) return null;
    dir = parent;
  }
}

function searchLines(text: string, cap = SEARCH_CHAR_LIMIT): string {
  const cleaned = scrubSecrets(text, true);
  return cleaned.length > cap ? `${cleaned.slice(0, cap)}\n…(results capped)` : cleaned;
}

const hostSearch: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_search',
      description:
        'Search inside the workspace (or a folder under it): list files recursively, and/or grep file contents for a query. ' +
        'Prefer this over walking folders with host_list or rereading files. Uses git grep / git ls-files in a repo, otherwise Select-String. Results are capped. Secret-looking files are skipped.',
      parameters: params(
        {
          query: { type: 'string', description: 'Text to find in file contents. Omit to only list file paths.' },
          path: { type: 'string', description: 'Folder or file to search, relative to the workspace or absolute inside it. Default: the workspace root, or the user folder.' },
          glob: { type: 'string', description: 'Optional file name filter, e.g. "*.ts" or "*.md".' },
        },
        [],
      ),
    },
  },
  label: (a) => {
    const q = str(a.query);
    const p = clipText(str(a.path) || 'the workspace', 40);
    return q ? `Searching ${p} for ${clipText(q, 40)}` : `Listing files under ${p}`;
  },
  run: async (a, ctx) => {
    const scope = resolveHostPath(str(a.path) ? a.path : (ctx.workspaceRoot || HOME), ctx);
    if (!fs.existsSync(/* turbopackIgnore: true */ scope)) throw new Error(missingPathMessage(scope));
    const query = typeof a.query === 'string' ? a.query : '';
    const glob = str(a.glob);
    const gitRoot = findGitRoot(scope, ctx.workspaceRoot);
    let text = '';
    if (gitRoot) {
      const rel = path.relative(gitRoot, scope) || '.';
      const relPosix = rel.replace(/\\/g, '/');
      const pathspec = glob ? (relPosix === '.' ? glob : `${relPosix}/${glob}`) : relPosix;
      if (query) {
        const ran = await git(['grep', '-n', '-I', '-C', '3', '-e', query, '--', pathspec], gitRoot, 60);
        // git grep exits 1 when nothing matches.
        text = ran.text || (ran.code === 1 ? '' : ran.text);
        if (ran.code > 1 && !text) throw new Error(clipText(ran.text || 'git grep failed', 300));
      } else {
        const ran = await git(['ls-files', '--', pathspec], gitRoot, 60);
        if (ran.code !== 0 && !ran.text) throw new Error(clipText(ran.text || 'git ls-files failed', 300));
        text = ran.text;
      }
    } else {
      text = await powershellSearch(scope, query, glob);
    }
    const lines = text.split(/\r?\n/).filter((line) => {
      const file = line.split(':')[0] || line;
      return line.trim() && !SEARCH_SKIP.test(line) && !isSecretPath(file) && !isSecretPath(path.basename(file));
    });
    // With a query, results carry 3 lines of context ("file-12-…") around each match ("file:13:…").
    const limit = query ? SEARCH_LIMIT * 4 : SEARCH_LIMIT;
    const shown = lines.slice(0, limit);
    const matches = query ? shown.filter((l) => /^.+?:\d+:/.test(l)).length : shown.length;
    const more = lines.length > limit ? `\n…and more (narrow the query, path or glob)` : '';
    const body = searchLines(shown.join('\n') + more);
    const summary = query
      ? (matches ? `${matches} match${matches === 1 ? '' : 'es'} for ${clipText(query, 40)}` : `No matches for ${clipText(query, 40)}`)
      : `${Math.min(lines.length, SEARCH_LIMIT)} file${shown.length === 1 ? '' : 's'} under ${path.basename(scope) || scope}`;
    return { output: `${scope}${query ? ` (query: ${query})` : ''}:\n${body || '(no results)'}`, summary };
  },
};

/** Fallback when the folder is not a git repo: list or grep with Select-String, PowerShell 5.1-safe. */
async function powershellSearch(scope: string, query: string, glob: string): Promise<string> {
  const dir = fs.statSync(/* turbopackIgnore: true */ scope).isDirectory() ? scope : path.dirname(scope);
  const script =
    'param([string]$Root,[string]$Pattern,[string]$Glob,[int]$Limit)\n' +
    "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $ErrorActionPreference='SilentlyContinue'\n" +
    '$items = Get-ChildItem -LiteralPath $Root -Recurse -File | Where-Object { $_.FullName -notmatch ' +
    "'[\\/](node_modules|\.git|\.next|dist|build|out|coverage|target)[\\/]' }\n" +
    'if ($Glob) { $items = $items | Where-Object { $_.Name -like $Glob } }\n' +
    'if (-not $Pattern) { $items | Select-Object -First $Limit | ForEach-Object { $_.FullName }; return }\n' +
    '$n = 0; foreach ($f in $items) { if ($n -ge $Limit) { break }; $hits = Select-String -LiteralPath $f.FullName -Pattern $Pattern -SimpleMatch -Context 3,3 -ErrorAction SilentlyContinue; foreach ($h in $hits) { $pre = @($h.Context.PreContext); for ($i = 0; $i -lt $pre.Count; $i++) { Write-Output ($h.Path + \'-\' + ($h.LineNumber - $pre.Count + $i) + \'-\' + $pre[$i]) }; Write-Output ($h.Path + \':\' + $h.LineNumber + \':\' + $h.Line); $post = @($h.Context.PostContext); for ($i = 0; $i -lt $post.Count; $i++) { Write-Output ($h.Path + \'-\' + ($h.LineNumber + 1 + $i) + \'-\' + $post[$i]) }; Write-Output \'--\'; $n++; if ($n -ge $Limit) { break } } }\n';
  const tmp = path.join(os.tmpdir(), 'umbra-host-search');
  fs.mkdirSync(/* turbopackIgnore: true */ tmp, { recursive: true });
  const fileName = path.join(tmp, `${crypto.randomUUID()}.ps1`);
  fs.writeFileSync(/* turbopackIgnore: true */ fileName, `\uFEFF${script}`, 'utf8');
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileName, '-Root', dir, '-Limit', String(SEARCH_LIMIT)];
  if (query) args.push('-Pattern', query);
  if (glob) args.push('-Glob', glob);
  const child = spawn('powershell.exe', args, { cwd: dir, env: cleanEnv() as NodeJS.ProcessEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const ran = await collect(child, 60_000).finally(() => { try { fs.unlinkSync(/* turbopackIgnore: true */ fileName); } catch {} });
  return ran.text;
}

// ------------------------------------------------------------------ host_definition / host_summarize

const hostDefinition: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_definition',
      description:
        'Find where a function, class, type, interface, enum or const is defined in the workspace repo. Returns file:line and the definition with line numbers. ' +
        'Faster than searching and reading whole files.',
      parameters: params(
        {
          symbol: { type: 'string', description: 'The exact name, e.g. "resolveMove".' },
          path: { type: 'string', description: 'Optional folder inside the workspace (default: the workspace root).' },
        },
        ['symbol'],
      ),
    },
  },
  label: (a) => `Finding ${clipText(str(a.symbol), 50)}`,
  run: async (a, ctx) => {
    const symbol = str(a.symbol);
    const scope = resolveHostPath(str(a.path) ? a.path : (ctx.workspaceRoot || HOME), ctx);
    if (!fs.existsSync(/* turbopackIgnore: true */ scope)) throw new Error(missingPathMessage(scope));
    const root = findGitRoot(scope, ctx.workspaceRoot);
    if (!root) throw new Error('host_definition needs a git repo. Use host_search instead.');
    const defs = findDefinitions(root, symbol).filter((d) => !isSecretPath(d.file) && !isSecretPath(path.basename(d.file)));
    if (!defs.length) return { output: `No definition of ${symbol} found under ${root}. Try host_search for where it is used.`, summary: `No definition of ${clipText(symbol, 40)}` };
    const body = defs.map((d) => `${path.join(root, d.file)}:${d.line}\n${d.snippet}`).join('\n\n');
    return { output: searchLines(body), summary: `${defs.length} definition${defs.length === 1 ? '' : 's'} of ${clipText(symbol, 40)}` };
  },
};

const ASSIST_SYSTEM =
  'You summarize source files for another engineer who will edit them. Answer the question directly and concisely (at most about 250 words): ' +
  'what each file does, the key functions and types with their line numbers, and anything relevant to the question. No preamble, no rewritten code.';
const SUMMARY_INPUT_CHARS = 28_000;

const hostSummarize: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_summarize',
      description:
        'Hand a broad reading job to the fast assist model: give up to 8 files and a question, get back a short summary with line numbers. ' +
        'Use it instead of reading many files yourself, then host_read only the exact ranges you need.',
      parameters: params(
        {
          paths: { type: 'array', items: { type: 'string' }, description: 'Files to read (inside the workspace), up to 8.' },
          question: { type: 'string', description: 'What you need to know from them.' },
        },
        ['paths', 'question'],
      ),
    },
  },
  label: (a) => `Asking the assist model about ${Array.isArray(a.paths) ? a.paths.length : 0} file(s)`,
  run: async (a, ctx) => {
    const list = (Array.isArray(a.paths) ? a.paths : typeof a.paths === 'string' ? [a.paths] : []).map((x) => String(x)).filter(Boolean).slice(0, 8);
    const question = str(a.question);
    if (!list.length || !question) throw new Error('Give paths (a list of files) and a question.');
    let input = '';
    const used: string[] = [];
    const skipped: string[] = [];
    for (const given of list) {
      const file = resolveHostPath(given, ctx);
      if (!fs.existsSync(/* turbopackIgnore: true */ file)) throw new Error(missingPathMessage(file));
      const stat = fs.statSync(/* turbopackIgnore: true */ file);
      if (stat.isDirectory() || stat.size > FILE_BYTE_LIMIT) {
        skipped.push(path.basename(file));
        continue;
      }
      const buffer = fs.readFileSync(/* turbopackIgnore: true */ file);
      if (buffer.subarray(0, 8000).includes(0)) {
        skipped.push(path.basename(file));
        continue;
      }
      const room = SUMMARY_INPUT_CHARS - input.length;
      if (room < 600) {
        skipped.push(path.basename(file));
        continue;
      }
      const numbered = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n');
      input += `\n=== ${file} ===\n${clipText(numbered, room - 100)}\n`;
      used.push(path.basename(file));
    }
    if (!used.length) throw new Error('None of those could be read as text files.');
    ctx.progress?.({ summary: 'The assist model is reading…' });
    const reply = await coderChat('assist-30b', [{ role: 'system', content: ASSIST_SYSTEM }, { role: 'user', content: `${question}\n\nFiles:${scrubSecrets(input)}` }], [], 400);
    const answer = scrubSecrets(reply.message.content.trim()) || '(the assist model gave no answer)';
    return {
      output: `Assist model summary of ${used.join(', ')}${skipped.length ? ` (skipped: ${skipped.join(', ')})` : ''}:\n${answer}`,
      summary: `Summarized ${used.length} file${used.length === 1 ? '' : 's'}`,
    };
  },
};

/** After a .ts/.tsx write or edit in a workspace, add a quick typecheck of that package to the result. */
function withTypecheck(def: ToolDef): ToolDef {
  return {
    ...def,
    run: async (a, ctx) => {
      const result = await def.run(a, ctx);
      if (!ctx.workspaceRoot || (result.approval && !result.approval.status.startsWith('approved'))) return result;
      try {
        const file = resolveHostPath(a.path, ctx);
        if (!/\.(ts|tsx|mts|cts)$/i.test(file)) return result;
        ctx.progress?.({ summary: 'Typechecking…' });
        const note = await quickTypecheck(file, ctx.workspaceRoot);
        return note ? { ...result, output: result.output + note } : result;
      } catch {
        return result;
      }
    },
  };
}

// ------------------------------------------------------------------ review / tests / lessons

const REVIEW_SYSTEM =
  'You review a git diff right before it is committed. Check only: duplicate definitions (the same function, type or const defined twice), ' +
  'leftover debug code (console.log, debugger, commented-out blocks), broken or unused imports, changes unrelated to the rest of the diff, and secrets (tokens, keys, passwords). ' +
  'Reply with a short bullet list of concrete findings with file and line, or exactly "No problems found." At most 150 words.';
const REVIEW_DIFF_CHARS = 12_000;
const REVIEW_TIMEOUT_MS = 150_000;

/** The staged diff (plus unstaged tracked changes for commit -a), reviewed by the assist model. Advisory only. */
async function reviewDiff(repo: string, all: boolean): Promise<string> {
  try {
    let diff = (await git(['diff', '--cached', '--unified=2'], repo, 60)).text;
    if (all) diff += (await git(['diff', '--unified=2'], repo, 60)).text;
    diff = scrubSecrets(diff);
    if (!diff.trim()) return '';
    const text = diff.length > REVIEW_DIFF_CHARS ? `${diff.slice(0, REVIEW_DIFF_CHARS)}\n…(diff cut at ${REVIEW_DIFF_CHARS} characters)` : diff;
    const reply = await Promise.race([
      coderChat('assist-30b', [{ role: 'system', content: REVIEW_SYSTEM }, { role: 'user', content: text }], [], 400),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), REVIEW_TIMEOUT_MS)),
    ]);
    if (!reply) return 'Review: skipped (the assist model took too long).';
    return `Review (assist model):\n${scrubSecrets(reply.message.content.trim()) || 'No answer.'}`;
  } catch {
    return 'Review: skipped (the assist model is unavailable).';
  }
}

const hostTests: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_tests',
      description:
        'Run only the tests related to your changes (test files that import the changed files or are named after them), with the repo\u2019s own test runner. ' +
        'Default: everything changed since the last commit. Give files to pick source files yourself, or full: true for the whole suite.',
      parameters: params(
        {
          files: { type: 'array', items: { type: 'string' }, description: 'Source files whose tests to run (default: files changed since the last commit).' },
          full: { type: 'boolean', description: 'Run the whole test suite instead.' },
        },
        [],
      ),
    },
  },
  label: (a) => (a.full === true ? 'Running the full test suite' : 'Running related tests'),
  run: async (a, ctx) => {
    const scope = resolveHostPath(ctx.workspaceRoot || HOME, ctx);
    const root = findGitRoot(scope, ctx.workspaceRoot);
    if (!root) throw new Error('host_tests needs a git repo as the workspace.');
    if (a.full === true) {
      const r = await runTests(root, null, 300_000);
      return { output: scrubSecrets(`${r.summary}\n${r.output}`), summary: r.summary };
    }
    const given = Array.isArray(a.files) && a.files.length
      ? a.files.map((f) => path.relative(root, resolveHostPath(String(f), ctx)).replace(/\\/g, '/'))
      : changedFiles(root);
    const tests = relatedTests(root, given);
    const r = await runTests(root, tests, 180_000);
    return {
      output: scrubSecrets(`Changed: ${given.join(', ') || 'nothing'}\nRelated tests: ${tests.join(', ') || 'none found'}\n${r.summary}\n${r.output}`),
      summary: r.summary,
    };
  },
};

const hostLesson: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_lesson',
      description:
        'Record a recurring fix or pitfall for this project in one short sentence. It goes in the Lessons section of .umbra/PROJECT.md, which you see at the start of every run. Duplicates are skipped; the newest 30 are kept.',
      parameters: params({ text: { type: 'string', description: 'The lesson, e.g. "Run typecheck from the repo root; packages/rules/test has its own tsconfig."' } }, ['text']),
    },
  },
  label: () => 'Saving a lesson',
  run: async (a, ctx) => {
    if (!ctx.workspaceRoot) throw new Error('Lessons need a workspace folder.');
    const r = addLesson(ctx.workspaceRoot, scrubSecrets(str(a.text)));
    return { output: r.added ? `Saved. ${r.count} lesson${r.count === 1 ? '' : 's'} in .umbra/PROJECT.md.` : 'That lesson is already recorded.', summary: r.added ? 'Lesson saved' : 'Lesson already there' };
  },
};

export const HOST_TOOLS: ToolDef[] = [hostRun, hostRead, hostList, hostSearch, hostDefinition, hostSummarize, withTypecheck(hostWrite), withTypecheck(hostEdit), hostGit, hostTests, hostLesson];
