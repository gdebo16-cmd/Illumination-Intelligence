// lib/umbra/page-check.ts - check_page: open a page in a hidden browser and report what went wrong.
//
// A Flicker that changes code can read files and run builds, but until now it could never SEE
// the result: a page that compiles fine can still be blank, throw in the browser, or fail to load
// a file. This tool opens the page in a hidden ("headless") Edge or Chrome on this PC, waits for
// it to settle, and hands back the browser console's errors and warnings, requests that failed,
// and the text on the page. That closes the loop: change → check → fix.
//
// The browser is driven over the Chrome DevTools Protocol (a WebSocket the browser opens), so
// nothing extra needs installing. Each check gets its own throwaway browser profile, and only
// pages on this PC (localhost) or in the Refract virtual machine (http://vm:PORT) can be opened.

import 'server-only';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withVmTunnel } from '@/lib/refract/ssh';
import type { ToolContext, ToolDef, ToolResult } from './types';

const BROWSERS = [
  process.env.UMBRA_BROWSER,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter((p): p is string => Boolean(p));

/** How long a check may take in all, start to finish. */
const TOTAL_TIMEOUT_MS = 45_000;
/** How long to wait for the page's load event. */
const LOAD_TIMEOUT_MS = 20_000;
/** After loading, how long to keep listening (scripts often fail a moment after load). */
const DEFAULT_SETTLE_MS = 2_500;
const MAX_SETTLE_MS = 15_000;
/** How many lines of each kind are reported, and how long each may be. */
const MAX_LINES = 15;
const LINE_CHARS = 300;
const PAGE_TEXT_CHARS = 2_500;
/** The suite's own ports: the page is opened signed in as the Flicker's profile. */
const SUITE_PORTS = new Set(['3000', '3001']);

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > LINE_CHARS ? `${flat.slice(0, LINE_CHARS)}…` : flat;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Where the page is: on this PC, or in the virtual machine (reached through an SSH tunnel). */
function target(raw: string): { url: URL; vmPort?: number } {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    throw new Error(`"${raw}" isn't a web address. Use something like http://localhost:3001/halo.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https pages can be checked.');
  const host = url.hostname.toLowerCase();
  if (host === 'vm') {
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return { url, vmPort: port };
  }
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.localhost');
  if (!local) {
    throw new Error(
      'check_page only opens apps you are developing: pages on this PC (http://localhost:PORT/…) or in the Refract ' +
        'virtual machine (http://vm:PORT/…). For other websites use read_webpage.',
    );
  }
  return { url };
}

/** A tiny DevTools Protocol client: send a command and wait for its answer; hear events. */
class Cdp {
  private nextId = 1;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private listeners: ((method: string, params: Record<string, unknown>) => void)[] = [];
  private ws: WebSocket;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message: string } };
      if (msg.id !== undefined) {
        const w = this.waiting.get(msg.id);
        this.waiting.delete(msg.id);
        if (msg.error) w?.reject(new Error(msg.error.message));
        else w?.resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg.method, msg.params ?? {});
      }
    });
    ws.addEventListener('close', () => {
      for (const w of this.waiting.values()) w.reject(new Error('The browser closed.'));
      this.waiting.clear();
    });
  }
  static open(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('Could not talk to the hidden browser.')), { once: true });
    });
  }
  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(listener: (method: string, params: Record<string, unknown>) => void) {
    this.listeners.push(listener);
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

/** Start a hidden browser: the first one on this PC that starts (some Edge installs refuse to run hidden). */
async function startBrowser(): Promise<{ proc: ChildProcess; dir: string; pageWs: string }> {
  const found = BROWSERS.filter((p) => fs.existsSync(/* turbopackIgnore: true */ p));
  if (found.length === 0) throw new Error('No Chrome or Edge was found on this PC to check the page with (set UMBRA_BROWSER to its path).');
  let last: unknown;
  for (const exe of found) {
    try {
      return await startOne(exe);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

/** Start one browser, hidden, with a throwaway profile; returns its DevTools address for the open tab. */
async function startOne(exe: string): Promise<{ proc: ChildProcess; dir: string; pageWs: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umbra-check-'));
  const proc = spawn(
    exe,
    [
      '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-sync', '--disable-background-networking', '--mute-audio', '--window-size=1280,900',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  try {
    // The browser writes the port it picked into DevToolsActivePort.
    const portFile = path.join(dir, 'DevToolsActivePort');
    let port = 0;
    for (let i = 0; i < 150 && !port; i++) {
      if (proc.exitCode !== null) throw new Error('The hidden browser closed straight away.');
      try {
        port = Number(fs.readFileSync(/* turbopackIgnore: true */ portFile, 'utf8').split('\n')[0]);
      } catch {}
      if (!port) await sleep(100);
    }
    if (!port) throw new Error('The hidden browser did not start in time.');
    const tabs = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    const page = tabs.find((t) => t.type === 'page');
    if (!page) throw new Error('The hidden browser has no tab open.');
    return { proc, dir, pageWs: page.webSocketDebuggerUrl };
  } catch (err) {
    stopBrowser(proc, dir);
    throw err;
  }
}

function stopBrowser(proc: ChildProcess, dir: string): void {
  // Edge and Chrome start helper processes; end the whole tree.
  if (proc.pid && proc.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else proc.kill('SIGKILL');
  }
  // Its files stay locked for a moment after it ends.
  setTimeout(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }, () => undefined), 1_000);
}

interface Report {
  status?: number;
  finalUrl?: string;
  title?: string;
  text?: string;
  loaded: boolean;
  ms: number;
  errors: string[];
  warnings: string[];
  failed: string[];
}

/** Open `url` (already allowed) and collect what the browser saw. */
async function inspect(url: string, settleMs: number, cookie?: { name: string; value: string; url: string }): Promise<Report> {
  const { proc, dir, pageWs } = await startBrowser();
  const cdp = await Cdp.open(pageWs).catch((err) => {
    stopBrowser(proc, dir);
    throw err;
  });
  const report: Report = { loaded: false, ms: 0, errors: [], warnings: [], failed: [] };
  const add = (list: string[], line: string) => {
    const l = oneLine(line);
    if (l && !list.includes(l) && list.length < MAX_LINES * 2) list.push(l);
  };
  const requests = new Map<string, string>();
  let mainRequest = '';
  let loadedResolve: () => void = () => undefined;
  const loaded = new Promise<void>((r) => (loadedResolve = r));
  const where = (p: Record<string, unknown>) => {
    const frame = (p.stackTrace as { callFrames?: { url: string; lineNumber: number }[] } | undefined)?.callFrames?.[0];
    return frame?.url ? ` (at ${frame.url.replace(/^https?:\/\/[^/]+/, '')}:${frame.lineNumber + 1})` : '';
  };

  cdp.on((method, p) => {
    if (method === 'Runtime.consoleAPICalled') {
      const args = (p.args as { value?: unknown; description?: string }[] | undefined) ?? [];
      const text = args.map((a) => (a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : a.description ?? '')).join(' ');
      if (p.type === 'error' || p.type === 'assert') add(report.errors, `console.error: ${text}${where(p)}`);
      else if (p.type === 'warning') add(report.warnings, `console.warn: ${text}${where(p)}`);
    } else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails as { text?: string; exception?: { description?: string }; url?: string; lineNumber?: number } | undefined;
      const text = d?.exception?.description?.split('\n').slice(0, 3).join(' | ') ?? d?.text ?? 'Uncaught error';
      add(report.errors, `uncaught: ${text}${d?.url ? ` (at ${d.url.replace(/^https?:\/\/[^/]+/, '')}:${(d.lineNumber ?? 0) + 1})` : ''}`);
    } else if (method === 'Log.entryAdded') {
      const e = p.entry as { level: string; text: string; url?: string; source?: string };
      if (e.source === 'network') return; // reported below with the request itself
      if (e.level === 'error') add(report.errors, `${e.source ?? 'browser'}: ${e.text}`);
      else if (e.level === 'warning') add(report.warnings, `${e.source ?? 'browser'}: ${e.text}`);
    } else if (method === 'Network.requestWillBeSent') {
      const r = p.request as { url: string; method: string };
      requests.set(String(p.requestId), `${r.method} ${r.url}`);
      if (!mainRequest && p.type === 'Document') mainRequest = String(p.requestId);
    } else if (method === 'Network.responseReceived') {
      const r = p.response as { status: number; url: string };
      if (String(p.requestId) === mainRequest) report.status = r.status;
      // Browsers always ask for /favicon.ico; a missing one isn't a problem worth reporting.
      if (r.status >= 400 && !/\/favicon\.ico(\?|$)/.test(r.url)) add(report.failed, `${r.status} ${requests.get(String(p.requestId)) ?? r.url}`);
    } else if (method === 'Network.loadingFailed') {
      if (p.canceled) return;
      const why = String(p.blockedReason ?? p.errorText ?? 'failed');
      add(report.failed, `${why} ${requests.get(String(p.requestId)) ?? ''}`);
    } else if (method === 'Page.loadEventFired') {
      loadedResolve();
    }
  });

  const started = Date.now();
  try {
    await Promise.all([cdp.send('Runtime.enable'), cdp.send('Log.enable'), cdp.send('Network.enable'), cdp.send('Page.enable')]);
    if (cookie) await cdp.send('Network.setCookie', cookie);
    const nav = await cdp.send<{ errorText?: string }>('Page.navigate', { url });
    if (nav.errorText) {
      throw new Error(
        nav.errorText === 'net::ERR_CONNECTION_REFUSED'
          ? `Nothing is running at ${url} (connection refused). Start the dev server first.`
          : `The page could not be opened: ${nav.errorText}`,
      );
    }
    report.loaded = await Promise.race([loaded.then(() => true), sleep(LOAD_TIMEOUT_MS).then(() => false)]);
    await sleep(settleMs);
    report.ms = Date.now() - started;
    const page = await cdp.send<{ result: { value?: string } }>('Runtime.evaluate', {
      expression: 'JSON.stringify({ title: document.title, url: location.href, text: document.body ? document.body.innerText : "" })',
      returnByValue: true,
    });
    const info = JSON.parse(page.result.value ?? '{}') as { title?: string; url?: string; text?: string };
    report.title = info.title;
    report.finalUrl = info.url;
    report.text = info.text;
    return report;
  } finally {
    cdp.close();
    stopBrowser(proc, dir);
  }
}

function describe(asked: string, r: Report): ToolResult {
  const list = (title: string, lines: string[]) =>
    lines.length ? `\n${title} (${lines.length}):\n${lines.slice(0, MAX_LINES).map((l) => `- ${l}`).join('\n')}${lines.length > MAX_LINES ? '\n- …' : ''}` : '';
  const text = (r.text ?? '').replace(/\n{3,}/g, '\n\n').trim();
  const shownText = text.length > PAGE_TEXT_CHARS ? `${text.slice(0, PAGE_TEXT_CHARS)}\n…(page text continues)` : text;
  const moved = r.finalUrl && r.finalUrl !== asked ? `; ended up at ${r.finalUrl}` : '';
  const output = [
    `Checked ${asked} (HTTP ${r.status ?? '?'}, ${r.loaded ? 'loaded' : 'still loading after 20 s'}, ${(r.ms / 1000).toFixed(1)} s${moved}).`,
    `Title: ${r.title || '(none)'}`,
    list('Errors', r.errors) || '\nErrors: none',
    list('Failed requests', r.failed),
    list('Warnings', r.warnings),
    `\nText on the page:\n${shownText || '(the page shows no text: it may be blank, or still drawing)'}`,
  ]
    .filter(Boolean)
    .join('\n');
  const problems = r.errors.length + r.failed.length;
  const summary =
    problems === 0
      ? `No errors${r.warnings.length ? `, ${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}` : ''}`
      : [r.errors.length && `${r.errors.length} error${r.errors.length > 1 ? 's' : ''}`, r.failed.length && `${r.failed.length} failed request${r.failed.length > 1 ? 's' : ''}`]
          .filter(Boolean)
          .join(', ');
  return { output, summary: `HTTP ${r.status ?? '?'} · ${summary}` };
}

async function checkPage(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const asked = str(args.url);
  if (!asked) throw new Error('Give the url of the page to check.');
  const settle = Math.min(MAX_SETTLE_MS, Math.max(0, Number(args.wait_ms) || DEFAULT_SETTLE_MS));
  const { url, vmPort } = target(asked);
  const run = async (open: URL) => {
    // The suite's own pages need a profile: open them as the person this Flicker works for.
    const cookie =
      !vmPort && SUITE_PORTS.has(open.port) ? { name: 'assistant-user', value: ctx.userId, url: `${open.protocol}//${open.host}` } : undefined;
    return describe(url.href, await inspect(open.href, settle, cookie));
  };
  const work = vmPort
    ? withVmTunnel(vmPort, (localPort) => {
        const open = new URL(url.href);
        open.protocol = 'http:';
        open.hostname = '127.0.0.1';
        open.port = String(localPort);
        return run(open);
      })
    : run(url);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Checking the page took too long (45 s), so it was stopped.')), TOTAL_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const CHECK_PAGE_TOOL: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'check_page',
      description:
        'Open a page of the app you are working on in a hidden browser and see what really happens: the browser console errors and warnings, ' +
        'requests that failed (404s, missing files), the HTTP status, and the text on the page. Use it after a change to check it works, ' +
        'and when something "does not show" or "does not work" to find out why. Pages on this PC: http://localhost:PORT/path ' +
        '(the suite itself is http://localhost:3001 for dev). Apps running inside the Refract virtual machine: http://vm:PORT/path ' +
        '(start the dev server there first with refract_run, in the background). Other websites can\'t be opened; use read_webpage for those.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The page, e.g. "http://localhost:3001/halo" or "http://vm:5173/".' },
          wait_ms: { type: 'number', description: 'How long to keep watching after the page loads, in milliseconds (default 2500, max 15000).' },
        },
        required: ['url'],
      },
    },
  },
  label: (a) => `Checking ${str(a.url) || 'a page'} in a browser`,
  run: checkPage,
};
