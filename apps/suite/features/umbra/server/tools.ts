// features/umbra/server/tools.ts — the actions a bot can take.
//
// Each tool has two parts:
//   - a description for the model (name, what it does, what to pass in). The model reads these
//     and decides when to use a tool. This is the "function calling" format Ollama understands.
//   - the code that actually runs when the model asks for it.
//
// Safety: bots get exactly these tools and nothing else. No access to programs or settings on
// the PC, "read web page" refuses addresses inside your own network, and the Code helper
// (features/umbra/server/code.ts) only sees the one project folder chosen in the bot's settings.

import 'server-only';
import dns from 'node:dns/promises';
import net from 'node:net';
import db from '@/core/db/db';
import { USERS } from '@/core/db/profiles';
import { gpuQueue } from '@/core/queue/queue';
import { restartLocalComfy } from '@/core/queue/gpu/restart';
import { addBotNote, keyTerms, listBotNotes, listSharedFacts, termHits } from '@/core/chat/memory';
import { toolGroup } from '@/core/creators/plugin';
import type { ToolId } from '@/features/umbra/config/umbra';
import { calculate } from './calculator';
import { CODE_TOOLS } from './code';
import { CHECK_PAGE_TOOL } from './page-check';
import { HOST_TOOLS } from './host-tools';
import { PROD_TOOLS } from './prod-control';
import { CURSOR_TOOLS } from './cursor-agents';
import { TUTOR_TOOLS } from './tutor';
import type { ToolDef } from './types';

const SEARXNG_URL = process.env.SEARXNG_URL ?? 'http://127.0.0.1:8888';
const PAGE_TEXT_LIMIT = 6000; // characters of a web page handed to the model
const PAGE_BYTE_LIMIT = 2_000_000;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });

// ------------------------------------------------------------------ date & time
const datetime: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'get_datetime',
      description: "Get the current local date, day of the week, and time. Use whenever the answer depends on today's date or the time.",
      parameters: params({}, []),
    },
  },
  label: () => 'Checking the date and time',
  run: async () => {
    const now = new Date();
    const text = now.toLocaleString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    });
    return { output: text, summary: text };
  },
};

// Days between today and another date. Models are unreliable at counting days across months,
// so this does it in code.
const daysUntil: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'days_until',
      description: 'Count the days from today until a date (negative if the date has passed). Always use this for "how many days until/since" questions instead of counting yourself.',
      parameters: params({ date: { type: 'string', description: 'The date as YYYY-MM-DD, e.g. 2026-12-25' } }, ['date']),
    },
  },
  label: (a) => `Counting the days until ${str(a.date)}`,
  run: async (a) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(a.date));
    if (!match) throw new Error('Give the date as YYYY-MM-DD.');
    const [, y, m, d] = match.map(Number);
    const target = Date.UTC(y, m - 1, d);
    const now = new Date();
    const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((target - today) / 86_400_000);
    const text = days === 0 ? `${str(a.date)} is today.` : days > 0 ? `${days} days from today until ${str(a.date)}.` : `${str(a.date)} was ${-days} days ago.`;
    return { output: text, summary: text };
  },
};

// ------------------------------------------------------------------ calculator
const calculator: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Evaluate a math expression exactly. Supports + - * / % ^, parentheses, sqrt, abs, round, floor, ceil, ln, log, sin, cos, tan, pi, e. Always use this instead of doing arithmetic in your head.',
      parameters: params({ expression: { type: 'string', description: 'For example: (1250 * 0.07) + 12.5' } }, ['expression']),
    },
  },
  label: (a) => `Calculating ${str(a.expression)}`,
  run: async (a) => {
    const expression = str(a.expression);
    const value = calculate(expression);
    const shown = Number.isInteger(value) ? value.toString() : Number(value.toPrecision(12)).toString();
    return { output: `${expression} = ${shown}`, summary: `${expression} = ${shown}` };
  },
};

// ------------------------------------------------------------------ web search
type SearchHit = { title?: string; url?: string; content?: string };

/** One web search through SearXNG: the top results that have a link. */
async function searchWeb(query: string, limit: number): Promise<SearchHit[]> {
  let res: Response;
  try {
    res = await fetch(`${SEARXNG_URL}/search?${new URLSearchParams({ q: query, format: 'json' })}`, {
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('Web search is offline. SearXNG isn’t running (start Docker Desktop).');
  }
  if (!res.ok) throw new Error(`Web search failed (${res.status}).`);
  const data = (await res.json()) as { results?: SearchHit[] };
  return (data.results ?? []).filter((r) => r.url).slice(0, limit);
}

const webSearch: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web. Returns the top results with title, link and a short snippet. Use for anything current, factual, or that you are unsure about. Follow up with read_webpage for details.',
      parameters: params({ query: { type: 'string', description: 'What to search for, like you would type into a search engine.' } }, ['query']),
    },
  },
  label: (a) => `Searching the web for “${str(a.query)}”`,
  run: async (a) => {
    const query = str(a.query);
    if (!query) throw new Error('No search query given.');
    const results = await searchWeb(query, 6);
    if (results.length === 0) return { output: 'No results found.', summary: 'No results' };
    const output = results
      .map((r, i) => `${i + 1}. ${r.title ?? r.url}\n   ${r.url}\n   ${(r.content ?? '').slice(0, 300)}`)
      .join('\n');
    return {
      output,
      summary: `Found ${results.length} results`,
      links: results.map((r) => ({ title: r.title || r.url!, url: r.url! })),
    };
  },
};

// ------------------------------------------------------------------ read web page

// Refuse addresses on this PC or the home network, so a bot can't be tricked into
// reading ComfyUI, Ollama, the router, etc.
function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

async function checkPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('That isn’t a valid web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https links can be read.');
  const addresses = await dns.lookup(url.hostname, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new Error(`Couldn’t find the site ${url.hostname}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error('Pages on this PC or the home network can’t be read.');
  return url;
}

function htmlToText(html: string): { title: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const text = html
    .replace(/<(script|style|noscript|svg|head|nav|footer|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/[ \t\f\r]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
  return { title: title.replace(/\s+/g, ' '), text };
}

const readWebpage: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'read_webpage',
      description: 'Open a web page and read its text. Use after web_search to get details from a result, or when the user gives you a link.',
      parameters: params({ url: { type: 'string', description: 'The full link, starting with http:// or https://' } }, ['url']),
    },
  },
  label: (a) => {
    try {
      return `Reading ${new URL(str(a.url)).hostname}`;
    } catch {
      return 'Reading a web page';
    }
  },
  run: async (a) => {
    // Follow redirects by hand so every hop gets the same public-address check.
    let url = await checkPublicUrl(str(a.url));
    let res: Response | null = null;
    for (let hop = 0; hop < 5; hop++) {
      res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000),
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; UmbraBot/1.0)', Accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' },
      }).catch((err: Error & { cause?: { code?: string; message?: string } }) => {
        // "fetch failed" alone says nothing; add the underlying reason (no internet, blocked, timeout…).
        const why = err.cause?.code ?? err.cause?.message ?? err.name;
        throw new Error(`Couldn’t reach ${url.hostname}${why ? ` (${why})` : ''}.`);
      });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!next) break;
      url = await checkPublicUrl(new URL(next, url).toString());
    }
    if (!res || !res.ok) throw new Error(`The page couldn’t be opened (${res?.status ?? 'no response'}).`);
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw new Error(`That link isn’t a readable page (${type || 'unknown type'}).`);

    const buffer = await res.arrayBuffer();
    const body = new TextDecoder().decode(buffer.slice(0, PAGE_BYTE_LIMIT));
    const { title, text } = type.includes('html') ? htmlToText(body) : { title: '', text: body };
    const clipped = text.length > PAGE_TEXT_LIMIT ? `${text.slice(0, PAGE_TEXT_LIMIT)}\n…(page continues)` : text;
    return {
      output: `${title ? `Title: ${title}\n` : ''}URL: ${url}\n\n${clipped || '(no readable text on the page)'}`,
      summary: title || url.hostname,
      links: [{ title: title || url.hostname, url: url.toString() }],
    };
  },
};

// ------------------------------------------------------------------ research (several searches + pages in one call)
const RESEARCH_EXCERPT = 2200;

const research: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'research',
      description:
        'Multi-step web research in ONE call: runs up to 3 searches, opens the best distinct pages, and returns numbered source excerpts with links. Use for anything current, factual or comparative. Then answer from the sources and cite them as [1], [2] with their links.',
      parameters: params(
        {
          question: { type: 'string', description: 'What you need to find out.' },
          queries: { type: 'array', items: { type: 'string' }, description: 'Optional: up to 3 differently-worded searches. Defaults to the question.' },
          pages: { type: 'number', description: 'How many pages to open (1 to 5, default 4).' },
        },
        ['question'],
      ),
    },
  },
  label: (a) => `Researching “${str(a.question).slice(0, 60)}”`,
  run: async (a, ctx) => {
    // Small models sometimes put the question under another name, or send queries as one string.
    const rawQueries = Array.isArray(a.queries) ? a.queries : typeof a.queries === 'string' ? [a.queries] : [];
    const queries = rawQueries.map(str).filter(Boolean).slice(0, 3);
    const question = str(a.question) || str(a.query) || str(a.q) || str(a.topic) || queries[0] || '';
    if (!question) throw new Error('No question given: pass the question as "question".');
    if (queries.length === 0) queries.push(question);
    const settled = await Promise.allSettled(queries.map((q) => searchWeb(q, 8)));
    const lists = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
    if (lists.length === 0) throw (settled[0] as PromiseRejectedResult).reason;

    // Take results round-robin across the searches, one per site first, so the sources differ.
    const seen = new Set<string>();
    const hosts = new Set<string>();
    const want = Math.min(5, Math.max(1, Math.round(Number(a.pages)) || 4));
    const picked: SearchHit[] = [];
    for (let round = 0; round < 8 && picked.length < want; round++) {
      for (const list of lists) {
        const hit = list[round];
        if (!hit?.url || seen.has(hit.url) || picked.length >= want) continue;
        seen.add(hit.url);
        let host = '';
        try {
          host = new URL(hit.url).hostname;
        } catch {
          continue;
        }
        if (hosts.has(host) && round < 3) continue;
        hosts.add(host);
        picked.push(hit);
      }
    }
    if (picked.length === 0) return { output: 'No results found.', summary: 'No results' };

    const pages = await Promise.allSettled(picked.map((h) => readWebpage.run({ url: h.url }, ctx)));
    const blocks = picked.map((h, i) => {
      const page = pages[i];
      const body = page.status === 'fulfilled' ? page.value.output.slice(0, RESEARCH_EXCERPT) : `(page couldn’t be opened; search snippet only) ${(h.content ?? '').slice(0, 300)}`;
      return `[${i + 1}] ${h.title ?? h.url}\n${h.url}\n${body}`;
    });
    const opened = pages.filter((p) => p.status === 'fulfilled').length;
    return {
      output: `Sources for “${question}” (${queries.length} search${queries.length > 1 ? 'es' : ''}, ${opened} page${opened === 1 ? '' : 's'} read). Cite as [n] with the link; say if they disagree or look old; search again with a sharper query if they don’t answer it.\n\n${blocks.join('\n\n')}`,
      summary: `${picked.length} sources, ${opened} read`,
      links: picked.map((h) => ({ title: h.title || h.url!, url: h.url! })),
    };
  },
};

// ------------------------------------------------------------------ notes
const saveNote: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'save_note',
      description: 'Save a short note to remember in all future chats with this user, when they ask you to remember something: a preference, a fact about them, an ongoing plan. One fact per note.',
      parameters: params({ note: { type: 'string', description: 'The fact to remember, e.g. "Gabe is vegetarian".' } }, ['note']),
    },
  },
  label: () => 'Saving a note',
  run: async (a, ctx) => {
    const note = str(a.note).slice(0, 500);
    if (!note) throw new Error('The note was empty.');
    addBotNote(db, ctx.userId, ctx.botId, note);
    return { output: 'Saved.', summary: note };
  },
};

const recallMemory: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'recall_memory',
      description:
        'Look through what you and the user’s other Flickers have saved about them (preferences, people, projects, plans). Use it before asking the user something they may already have told you. An optional query narrows the list.',
      parameters: params({ query: { type: 'string', description: 'Optional words to look for, e.g. "candle project".' } }, []),
    },
  },
  label: (a) => (str(a.query) ? `Remembering “${str(a.query).slice(0, 40)}”` : 'Looking through memory'),
  run: async (a, ctx) => {
    const terms = keyTerms(str(a.query));
    const all = [...listBotNotes(db, ctx.botId), ...listSharedFacts(db, ctx.userId)];
    const found = (terms.length ? all.filter((m) => termHits(m.fact, terms) > 0) : all).slice(0, 25);
    const output = found.length ? found.map((m) => `- [${m.category}] ${m.fact}`).join('\n') : 'Nothing saved about that yet.';
    return { output, summary: `${found.length} remembered` };
  },
};

// ------------------------------------------------------------------ the line for the graphics card
// Pictures, videos, figures, sounds and local chat all wait in one line (core/queue/queue.ts). A
// Flicker that makes things can look at the line, and clear it when the person asks.
const who = (userId: string | null) => (userId && userId in USERS ? USERS[userId as keyof typeof USERS] : 'someone');
const minutes = (seconds: number) => (seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`);

const queueStatus: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'queue_status',
      description: 'See the line for the graphics card: every picture, video, 3D figure, sound and local chat reply that is being made right now (on which computer, for how long) or waiting, each with a job id for cancel_job. Also what each ComfyUI itself says it is doing, which shows work that is stuck or left over. Use it when the user asks what is running, or something seems stuck or slow.',
      parameters: params({}, []),
    },
  },
  label: () => 'Looking at the line for the graphics card',
  run: async () => {
    const jobs = gpuQueue.listJobs();
    const lines = jobs.map((j) => (j.state === 'running' ? `- [${j.id}] RUNNING on ${j.machine ?? 'a computer'} for ${minutes(j.seconds)}: ${j.what} (for ${who(j.userId)})` : `- [${j.id}] waiting ${minutes(j.seconds)}: ${j.what} (for ${who(j.userId)})`));
    const running = jobs.filter((j) => j.state === 'running').length;
    // What each ComfyUI says for itself. More work there than this line knows of means something was left behind.
    const comfy = await gpuQueue.comfyLines();
    const known = jobs.filter((j) => j.state === 'running' && j.what !== 'A ComfyUI job' && !j.what.startsWith('Chat')).length;
    const busy = comfy.reduce((n, c) => n + c.running, 0);
    const machines = comfy.map((c) => `- ComfyUI on ${c.name}: ${c.online ? `${c.running ? `making ${c.running}` : 'idle'}${c.pending ? `, ${c.pending} waiting in its own line` : ''}` : 'not answering (switched off, or it has lost its graphics card: restart_comfyui cures that on the Raider)'}`);
    const leftover = busy > known ? '\nA ComfyUI is working on something this line does not know about (left over from before the app restarted, or started in ComfyUI itself). clear_queue stops it.' : '';
    const line = jobs.length ? `${lines.join('\n')}\n(Your own reply is one of the running chat jobs. A job running much longer than usual is probably stuck: a picture takes under a minute, a sound seconds, a figure 5 to 20 minutes.)` : 'The line is empty: nothing is being made and nothing is waiting.';
    return { output: `${line}\n\nThe computers:\n${machines.join('\n')}${leftover}`, summary: `${running} running, ${jobs.length - running} waiting` };
  },
};

const clearQueue: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'clear_queue',
      description: 'Clear the line for the graphics card: stop every picture, video, figure and sound being made, on both computers, and take out everything that is waiting. Chat replies are not stopped. Stopped things are not finished later; they have to be asked for again. Only use it when the user asks to clear or unstick the queue.',
      parameters: params({}, []),
    },
  },
  label: () => 'Clearing the line for the graphics card',
  run: async () => {
    const { removed, stopped } = await gpuQueue.clear();
    const output = removed + stopped === 0 ? 'There was nothing to clear: no picture, video, figure or sound was being made or waiting.' : `Cleared. Stopped ${stopped} that ${stopped === 1 ? 'was' : 'were'} being made and took ${removed} out of the line. Each shows as stopped where it was started, and can be asked for again.`;
    return { output, summary: `Stopped ${stopped}, removed ${removed}` };
  },
};
const cancelJob: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'cancel_job',
      description: 'Stop ONE job in the line for the graphics card, by the id queue_status shows (like "j12"): a waiting job is taken out, a picture, video, figure or sound being made is stopped. It is not finished later. A chat reply cannot be stopped this way. Use it when the user asks to stop a particular job.',
      parameters: params({ id: { type: 'string', description: 'The job id from queue_status, e.g. "j12".' } }, ['id']),
    },
  },
  label: (a) => `Stopping job ${str(a.id).slice(0, 12)}`,
  run: async (a) => {
    const result = await gpuQueue.cancelJob(str(a.id).trim().replace(/^\[|\]$/g, ''));
    const output = {
      removed: 'Taken out of the line before it started.',
      stopped: 'Stopped. It shows as stopped where it was started, and can be asked for again.',
      chat: 'That one is a chat reply, which cannot be stopped from here. The user can press the stop button in that chat.',
      missing: 'There is no job with that id in the line now (it may have just finished). Use queue_status to see the current ids.',
    }[result];
    return { output, summary: result };
  },
};

const restartComfy: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'restart_comfyui',
      description: 'Close and start again the ComfyUI on the Raider (the program that makes pictures, videos, 3D figures and sounds). Everything it is making or has waiting is lost. Takes about half a minute. Use it only when the user asks, or when a job stays stuck after clear_queue, or queue_status says the Raider’s ComfyUI is not answering. It cannot restart the other PC’s ComfyUI.',
      parameters: params({}, []),
    },
  },
  label: () => 'Restarting ComfyUI on the Raider',
  run: async () => {
    // What this line had there is lost with it: say so to each job now, instead of leaving them to time out.
    await gpuQueue.clear().catch(() => undefined);
    const seconds = await restartLocalComfy();
    return { output: `ComfyUI on the Raider was closed and started again; it answered after ${seconds} seconds and is ready. Whatever it was making was lost and has to be asked for again. It now runs out of sight, without a window of its own.`, summary: `Back after ${seconds} s` };
  },
};
const QUEUE_TOOLS = [queueStatus, cancelJob, clearQueue, restartComfy];

// ------------------------------------------------------------------ the list

/**
 * Tool id (from the bot's settings) → the functions it gives the model. These are Umbra's own.
 * Other apps add theirs under the same ids through their plugins (core/creators/plugin.ts):
 * make_image and edit_image from Prism, the "eclipse" tools from Eclipse, list_creations and
 * creative_code from core. toolsFor() below puts the two together.
 */
const TOOLS_BY_ID: Partial<Record<ToolId, ToolDef[]>> = {
  datetime: [datetime, daysUntil],
  calculator: [calculator],
  web_search: [webSearch],
  read_webpage: [readWebpage],
  research: [research],
  notes: [saveNote, recallMemory],
  // Any Flicker that makes things can look at the line for the graphics card and clear it.
  make_image: QUEUE_TOOLS,
  creator: QUEUE_TOOLS,
  eclipse: QUEUE_TOOLS,
  // Both kinds of coder can open the page they're working on in a hidden browser (page-check.ts).
  code: [...CODE_TOOLS, CHECK_PAGE_TOOL],
  // The Coder side's tools for the real Raider: commands, files, git (host-tools.ts). Risky ones wait for your OK.
  host: [...HOST_TOOLS, CHECK_PAGE_TOOL],
  host_ops: PROD_TOOLS,
  // Hand coding jobs to Cursor's cloud agents; starting one waits for your OK (cursor-agents.ts).
  cursor: CURSOR_TOOLS,
  // The Code tutor's: look at the code and its history, change nothing (tutor.ts).
  tutor: TUTOR_TOOLS,
};

/** The tools a bot with these settings may use, keyed by the function name the model calls. */
export function toolsFor(ids: ToolId[]): Map<string, ToolDef> {
  const map = new Map<string, ToolDef>();
  for (const id of ids) for (const def of [...(TOOLS_BY_ID[id] ?? []), ...toolGroup(id)]) map.set(def.schema.function.name, def);
  return map;
}

