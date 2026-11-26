// lib/umbra/host-tools.ts - the Coder side's tools for the REAL Raider (the PC this app runs on):
// run a PowerShell command, read / list / write / edit files, and run git in a folder.
//
// Safety:
//   - Ordinary work runs straight away: reading, listing, searching, builds and tests, editing files
//     in your user folder, git add / commit / status / diff / log and the like.
//   - Risky work waits for your OK first, on the same Approve / Deny card Prod control and Cursor
//     agents use (lib/umbra/prod-control.ts, requestApproval): deleting, moving or overwriting with a
//     command, killing processes, shutdown / restart, registry, formats and disks, execution policy,
//     installs, network / firewall / user / permission changes, anything elevated, git push / reset
//     --hard / clean / rebase / force, npm publish, and writes under C:\Windows or Program Files.
//     The card shows the exact command. Nothing runs until you approve; no answer in 10 minutes means no.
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
import { locate } from '@/lib/text-match';
import { currentApproval, requestApproval, setApprovalOutcome } from './prod-control';
import { COPY_HINT, type ApprovalView, type ToolContext, type ToolDef, type ToolResult } from './types';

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
  return [...reasons];
}

/** A reason to refuse a command outright (it goes for secrets), or null. */
export function secretCommandReason(command: string): string | null {
  for (const [pattern, what] of SECRET_COMMAND) if (pattern.test(command)) return what;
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
function workDir(given: unknown): string {
  const dir = str(given) ? path.resolve(HOME, str(given).replace(/^~(?=$|[\\/])/, HOME)) : HOME;
  if (!fs.existsSync(/* turbopackIgnore: true */ dir) || !fs.statSync(/* turbopackIgnore: true */ dir).isDirectory()) throw new Error(`The folder "${dir}" doesn't exist.`);
  return dir;
}

// ------------------------------------------------------------------ host_run

const hostRun: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_run',
      description:
        'Run a Windows PowerShell 5.1 command on the real Raider PC (not a virtual machine). Give cwd (the project folder) so it runs there. Use it for builds, tests, git grep, npm scripts and the like. ' +
        'Safe commands run straight away. Risky ones (deleting or moving files, killing processes, installs, git push / reset --hard, registry, network or user changes, anything elevated, shutdown) ' +
        'make the user an Approve / Deny card first and run only if they approve. Use the file tools to edit files, not commands. Commands that touch .env files, keys or the environment are refused. ' +
        'No keyboard input is possible, so pass -y or --yes style flags. PowerShell 5.1: no ??, use -LiteralPath, join commands with ; not &&.',
      parameters: params(
        {
          command: { type: 'string', description: 'The PowerShell command to run.' },
          cwd: { type: 'string', description: 'Folder to run in, e.g. "C:\\Users\\gdebo\\Projects\\project-tenebris". Default: the user folder.' },
          timeout_seconds: { type: 'number', description: `Stop it after this many seconds. Default ${DEFAULT_TIMEOUT_S}, up to ${MAX_TIMEOUT_S}.` },
        },
        ['command'],
      ),
    },
  },
  label: (a) => `Running ${clipText(str(a.command).replace(/\s+/g, ' '), 70)}`,
  run: async (a, ctx) => {
    const command = typeof a.command === 'string' ? a.command.trim() : '';
    if (!command) throw new Error('The command was empty.');
    if (command.length > COMMAND_CHAR_LIMIT) throw new Error(`The command is too long (${command.length} characters; keep it under ${COMMAND_CHAR_LIMIT}). Write a script with host_write and run that.`);
    const refused = secretCommandReason(command);
    if (refused) throw new Error(`Refused: that command touches ${refused}. Secrets are never read or shown, so it was not run.`);
    const cwd = workDir(a.cwd);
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
    const ran = await powershell(command, cwd, timeoutS);
    const done = resultOf(ran, true);
    if (approval) approval = setApprovalOutcome(approval.id, done.failed ? 'failed' : 'done', done.summary) ?? approval;
    return { output: done.output, summary: approval ? `Approved, then: ${done.summary}` : done.summary, ...(approval ? { approval } : {}) };
  },
};

// ------------------------------------------------------------------ host_read / host_list

const hostRead: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_read',
      description: 'Read a text file anywhere on the Raider, with line numbers. Long files come in pages: pass start_line to continue. Files that may hold passwords or keys (.env, .pem, ssh keys) are refused.',
      parameters: params(
        {
          path: { type: 'string', description: 'Full path, e.g. "C:\\Users\\gdebo\\Projects\\project-tenebris\\package.json".' },
          start_line: { type: 'number', description: 'First line to show (default 1).' },
          end_line: { type: 'number', description: 'Last line to show (default: as many as fit).' },
        },
        ['path'],
      ),
    },
  },
  label: (a) => `Reading ${clipText(str(a.path), 70)}`,
  run: async (a) => {
    const file = resolvePath(a.path);
    const stat = fs.statSync(/* turbopackIgnore: true */ file);
    if (stat.isDirectory()) throw new Error('That is a folder; use host_list.');
    if (stat.size > FILE_BYTE_LIMIT) throw new Error('That file is too big to read. Use host_run with git grep or Select-String to find the part you need.');
    const buffer = fs.readFileSync(/* turbopackIgnore: true */ file);
    if (buffer.subarray(0, 8000).includes(0)) throw new Error('That isn\u2019t a text file.');
    const lines = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n');
    const from = Math.max(1, Math.floor(Number(a.start_line) || 1));
    const wanted = Number(a.end_line) ? Math.min(lines.length, Math.floor(Number(a.end_line))) : lines.length;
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
    const more = last < lines.length ? `\n…(lines ${last + 1}-${lines.length} not shown; call again with start_line ${last + 1})` : '';
    return {
      output: `${file} (${lines.length} lines):\n${scrubSecrets(out.join('\n'))}${more}${COPY_HINT}`,
      summary: `Read ${path.basename(file)}, lines ${from}-${last}`,
    };
  },
};

const hostList: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'host_list',
      description: 'List the files and folders in a folder on the Raider. Folders end with "/". Files that may hold secrets are not listed.',
      parameters: params({ path: { type: 'string', description: 'Folder path. Default: the user folder.' } }, []),
    },
  },
  label: (a) => `Looking in ${clipText(str(a.path) || 'the user folder', 70)}`,
  run: async (a) => {
    const dir = str(a.path) ? resolvePath(a.path) : HOME;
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
        'Writes in the user folder run straight away; writes elsewhere (outside the user folder, C:\\Windows, Program Files) wait for the user\u2019s OK. Never write .env files or keys.',
      parameters: params({ path: { type: 'string', description: 'Full path of the file.' }, content: { type: 'string', description: 'The complete new text of the file.' } }, ['path', 'content']),
    },
  },
  label: (a) => `Writing ${clipText(str(a.path), 70)}`,
  run: async (a, ctx) => {
    const file = resolvePath(a.path);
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
    const file = resolvePath(a.path);
    if (!fs.existsSync(/* turbopackIgnore: true */ file) || !fs.statSync(/* turbopackIgnore: true */ file).isFile()) throw new Error('That file doesn\u2019t exist. Use host_write to create it.');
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

/** Why this git command needs approval (empty: it runs straight away). */
export function gitRisks(args: string[]): string[] {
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
  if (sub === 'restore' && !has('--staged')) reasons.push('it throws away uncommitted changes');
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
        'status, diff, log, add, commit, branch, switch, fetch and pull run straight away. push, reset --hard, clean, rebase, merge, restore, force options and anything that discards or publishes work wait for the user\u2019s OK. ' +
        'A commit is refused if the staged changes contain a token, key or password. Do not commit or push unless the user asked you to.',
      parameters: params(
        {
          repo: { type: 'string', description: 'The repo folder, e.g. "C:\\Users\\gdebo\\Projects\\project-tenebris".' },
          args: { type: 'string', description: 'Everything after "git", e.g. "status" or "commit -m \\"message\\"".' },
        },
        ['repo', 'args'],
      ),
    },
  },
  label: (a) => `git ${clipText(str(a.args), 60)}`,
  run: async (a, ctx) => {
    const repo = workDir(a.repo);
    const args = splitArgs(typeof a.args === 'string' ? a.args.replace(/^\s*git\s+/i, '') : '');
    if (!args.length) throw new Error('Say what git should do, e.g. args "status".');
    if (args.some((x) => isSecretPath(x.replace(/^.*:/, '')))) throw new Error('Refused: that git command names a file that may hold passwords or keys.');
    const sub = args.find((x) => !x.startsWith('-')) ?? '';
    if (sub === 'credential' || sub === 'credential-store' || sub === 'credential-manager') throw new Error('Refused: git credentials are never touched.');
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

    const ran = await git(args, repo, MAX_TIMEOUT_S);
    const done = resultOf(ran, false);
    if (approval) approval = setApprovalOutcome(approval.id, done.failed ? 'failed' : 'done', done.summary) ?? approval;
    return { output: done.output, summary: approval ? `Approved, then: ${done.summary}` : done.summary, ...(approval ? { approval } : {}) };
  },
};

export const HOST_TOOLS: ToolDef[] = [hostRun, hostRead, hostList, hostWrite, hostEdit, hostGit];
