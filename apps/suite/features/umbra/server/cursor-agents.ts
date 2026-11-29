// features/umbra/server/cursor-agents.ts — "Cursor agents": a Flicker can hand a coding job on a GitHub repo to
// a Cursor cloud agent, then check on it and read back what it did.
//
// How it works:
//   - It talks to Cursor's Cloud Agents API (https://api.cursor.com/v1, docs at
//     cursor.com/docs/cloud-agent/api/endpoints) with the key in CURSOR_API_KEY (apps/suite/.env).
//     Without a key every tool says so plainly and nothing is sent.
//   - cursor_launch makes a request (table UmbraApproval, the same card and Approve / Deny route
//     as Prod control's restart, features/umbra/server/prod-control.ts) and waits for your answer. Only after
//     you approve does it start the agent. The agent works in Cursor's cloud on its own new
//     cursor/... branch: nothing runs on this PC and the branch it starts from isn't touched.
//   - cursor_status and cursor_list only read, so they run without asking.
//   - The key is only ever sent to api.cursor.com in a header. It is never put in a tool result,
//     a log or an error message (scrub() takes key-shaped text out of anything Cursor sends back).

import 'server-only';
import { currentApproval, requestApproval, setApprovalOutcome } from './prod-control';
import type { ApprovalView, ToolContext, ToolDef, ToolResult } from './types';

const API = 'https://api.cursor.com/v1';
const POLL_MS = 2_000;
/** cursor_status checks this often while it waits for an agent to finish. */
const STATUS_POLL_MS = 15_000;
/** The longest cursor_status waits in one call. */
const MAX_WAIT_MINUTES = 10;
const TASK_LIMIT = 20_000;
const RESULT_LIMIT = 6_000;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const params = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const NO_KEY =
  'Cursor agents aren\'t set up yet: there is no CURSOR_API_KEY in apps/suite/.env, so nothing was sent to Cursor. ' +
  'Tell the user a Cursor API key (Cursor Dashboard, API Keys) has to be added there and the app restarted before you can use Cursor.';
const noKeyResult = (): ToolResult => ({ output: NO_KEY, summary: 'No Cursor API key set up yet' });

function apiKey(): string | null {
  const key = (process.env.CURSOR_API_KEY ?? '').trim();
  return key ? key : null;
}

/** Take anything that looks like a key or token out of text before a Flicker or a log sees it. */
function scrub(text: string): string {
  let out = text
    .replace(/crsr_[A-Za-z0-9_-]+/g, '[hidden]')
    .replace(/github_pat_[A-Za-z0-9_]+/g, '[hidden]')
    .replace(/gh[pousr]_[A-Za-z0-9]+/g, '[hidden]')
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [hidden]');
  const key = apiKey();
  if (key) out = out.split(key).join('[hidden]');
  return out;
}

interface CursorAgent {
  id: string;
  name?: string;
  status?: string;
  url?: string;
  createdAt?: string;
  updatedAt?: string;
  latestRunId?: string;
  repos?: { url: string; startingRef?: string; prUrl?: string }[];
  autoCreatePR?: boolean;
}

interface CursorRun {
  id: string;
  agentId?: string;
  status: string;
  createdAt?: string;
  updatedAt?: string;
  durationMs?: number;
  result?: string;
  git?: { branches?: { repoUrl: string; branch?: string; prUrl?: string }[] };
}

const ACTIVE_RUN = ['CREATING', 'RUNNING', 'WAITING_FOR_BACKGROUND_WORK'];

/** One call to Cursor's API. Errors come back as plain sentences with no secrets in them. */
async function cursorApi<T>(method: 'GET' | 'POST', pathname: string, body?: unknown): Promise<T> {
  const key = apiKey();
  if (!key) throw new Error(NO_KEY);
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${API}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new Error(`Couldn't reach Cursor's API: ${scrub((err as Error).message)}`);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    const hint =
      res.status === 401 ? ' (Cursor refused the CURSOR_API_KEY: it may be wrong or revoked)'
      : res.status === 403 ? ' (the key has no access to this; the repo may not be connected to Cursor)'
      : res.status === 404 ? ' (Cursor has no agent or repo by that name for this key)'
      : res.status === 429 ? ' (too many requests; wait a minute and try again)'
      : '';
    throw new Error(`Cursor's API answered ${res.status}${hint}: ${scrub(text).slice(0, 600) || 'no details'}`);
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new Error('Cursor\'s API sent back something that isn\'t JSON.');
  }
}

/** "owner/repo" or a full https URL → a repo URL Cursor accepts. */
function repoUrl(raw: string): string | null {
  const value = raw.replace(/\.git$/, '').replace(/\/+$/, '');
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `https://github.com/${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname.split('/').filter(Boolean).length < 2) return null;
  return `https://${url.host}${url.pathname}`;
}

const validId = (id: string) => /^[A-Za-z0-9_-]{3,120}$/.test(id);

function minutes(ms?: number): string {
  if (!ms) return '';
  const m = Math.round(ms / 60_000);
  return m < 1 ? 'under a minute' : `${m} minute${m === 1 ? '' : 's'}`;
}

/** What the model reads about one agent and its latest run. */
function describe(agent: CursorAgent, run: CursorRun | null): { text: string; links: { title: string; url: string }[] } {
  const links: { title: string; url: string }[] = [];
  if (agent.url) links.push({ title: agent.name ? `Cursor agent: ${agent.name}` : 'Cursor agent', url: agent.url });
  const lines = [
    `Agent: ${agent.id}${agent.name ? ` (${agent.name})` : ''}`,
    `Agent status: ${agent.status ?? 'unknown'}`,
  ];
  if (agent.url) lines.push(`Open in Cursor: ${agent.url}`);
  const repo = agent.repos?.[0];
  if (repo) lines.push(`Repo: ${repo.url}${repo.startingRef ? ` (started from ${repo.startingRef})` : ''}`);
  if (run) {
    lines.push(`Latest run: ${run.status}${run.durationMs ? `, took ${minutes(run.durationMs)}` : ''}`);
    for (const b of run.git?.branches ?? []) {
      lines.push(`Pushed: ${b.repoUrl}${b.branch ? ` branch ${b.branch}` : ''}${b.prUrl ? `, pull request ${b.prUrl}` : ''}`);
      if (b.prUrl) links.push({ title: 'Pull request', url: b.prUrl });
    }
    if (!run.git?.branches?.length && !ACTIVE_RUN.includes(run.status)) lines.push('Pushed: nothing yet.');
    if (run.result) {
      const result = scrub(run.result);
      lines.push(`Its summary:\n${result.length > RESULT_LIMIT ? `${result.slice(0, RESULT_LIMIT)}\n[…cut, the rest is on the agent's page]` : result}`);
    } else if (ACTIVE_RUN.includes(run.status)) {
      lines.push('Still working. Check again with cursor_status (wait_minutes lets you wait for it).');
    }
  }
  return { text: lines.join('\n'), links };
}

async function loadAgent(id: string): Promise<{ agent: CursorAgent; run: CursorRun | null }> {
  const agent = await cursorApi<CursorAgent>('GET', `/agents/${encodeURIComponent(id)}`);
  const run = agent.latestRunId
    ? await cursorApi<CursorRun>('GET', `/agents/${encodeURIComponent(id)}/runs/${encodeURIComponent(agent.latestRunId)}`)
    : null;
  return { agent, run };
}

// ------------------------------------------------------------------ the tools

const cursorLaunch: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'cursor_launch',
      description:
        'Hand a coding job to a Cursor cloud agent. It works on a copy of a GitHub repo in Cursor\'s cloud and pushes its work to its own new cursor/... branch ' +
        '(never straight to the branch it starts from, and nothing runs on this PC). Asks the user first: they tap Approve on the card in this chat, and nothing is sent ' +
        'to Cursor if they deny it or don\'t answer within 10 minutes. Only use it when the user asked for that coding work. Write the task as a complete brief: ' +
        'what to change or build, where, any rules to follow, and how to tell it is done. Returns the agent id; check on it with cursor_status.',
      parameters: params(
        {
          task: { type: 'string', description: 'The full brief for the Cursor agent.' },
          repo: { type: 'string', description: 'The repo, e.g. "https://github.com/owner/repo" or "owner/repo". Leave out to use the repo picked in this chat.' },
          branch: { type: 'string', description: 'Branch to start from. Default: main.' },
          open_pr: { type: 'boolean', description: 'Open a pull request when it finishes (nothing is merged). Default: false, you get the branch.' },
          name: { type: 'string', description: 'Optional short name for the agent.' },
        },
        ['task'],
      ),
    },
  },
  label: () => 'Asking to start a Cursor agent',
  run: async (a, ctx: ToolContext): Promise<ToolResult> => {
    if (!apiKey()) return noKeyResult();
    const task = str(a.task);
    if (!task) throw new Error('The task was empty. Write the full brief for the Cursor agent.');
    if (task.length > TASK_LIMIT) throw new Error(`The task is too long (${task.length} characters; keep it under ${TASK_LIMIT}).`);
    const rawRepo = str(a.repo) || ctx.workshop?.url || '';
    if (!rawRepo) throw new Error('Say which repo: pass repo, e.g. "https://github.com/owner/repo".');
    const repo = repoUrl(rawRepo);
    if (!repo) throw new Error(`"${rawRepo.slice(0, 200)}" isn't a repo address Cursor can use. Pass an https URL like https://github.com/owner/repo.`);
    const branch = str(a.branch) || 'main';
    if (!/^[\w.\-/]{1,200}$/.test(branch)) throw new Error(`"${branch.slice(0, 200)}" isn't a branch name.`);
    const openPr = a.open_pr === true;
    const name = str(a.name).slice(0, 100);

    const brief = task.length > 700 ? `${task.slice(0, 700)}…` : task;
    const detail = [
      `Repo: ${repo}, starting from ${branch}.`,
      `A Cursor cloud agent works on it in Cursor's cloud and pushes to its own new cursor/… branch. ${branch} and this PC aren't touched.`,
      openPr ? 'When it finishes, it opens a pull request for you to review. Nothing is merged.' : 'No pull request is opened; you get the branch name.',
      `Task: ${brief}`,
    ];
    let view: ApprovalView = requestApproval(ctx, 'cursor_launch', 'Start a Cursor agent?', detail);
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
    if (view.status === 'expired') {
      return { output: 'The user didn\'t answer within 10 minutes, so no Cursor agent was started.', summary: 'No answer, so nothing ran', approval: view };
    }
    if (view.status === 'denied') {
      return { output: 'The user said no, so no Cursor agent was started.', summary: 'You said no, so nothing ran', approval: view };
    }
    if (view.status !== 'approved') {
      return { output: `The request couldn't go ahead: ${view.note ?? 'unknown reason'}. No Cursor agent was started.`, summary: 'Couldn\'t start', approval: view };
    }

    view = setApprovalOutcome(view.id, 'running', 'Starting the Cursor agent…') ?? view;
    ctx.progress?.({ summary: 'Starting the Cursor agent', approval: view });
    const body: Record<string, unknown> = {
      prompt: { text: task },
      repos: [{ url: repo, startingRef: branch }],
      autoCreatePR: openPr,
    };
    if (name) body.name = name;
    try {
      const made = await cursorApi<{ agent: CursorAgent; run?: CursorRun }>('POST', '/agents', body);
      const agent = made.agent;
      if (!agent?.id) throw new Error('Cursor didn\'t send back an agent id.');
      view = setApprovalOutcome(view.id, 'done', agent.url ? `Started: ${agent.url}` : `Started agent ${agent.id}`) ?? view;
      const { text, links } = describe(agent, made.run ?? null);
      return {
        output:
          `The user approved, and the Cursor agent started.\n${text}\n` +
          'It usually takes several minutes. Check on it with cursor_status (pass wait_minutes to wait for it), then tell the user what it did and link the branch or pull request.',
        summary: 'Cursor agent started',
        links,
        approval: view,
      };
    } catch (err) {
      const message = scrub((err as Error).message);
      view = setApprovalOutcome(view.id, 'failed', message.slice(0, 300)) ?? view;
      return { output: `The user approved, but Cursor didn't start the agent: ${message}`, summary: 'Cursor didn\'t start it', approval: view };
    }
  },
};

const cursorStatus: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'cursor_status',
      description:
        'Check on a Cursor cloud agent started with cursor_launch: whether it is still working, and once it is done, its own summary of what it did and the branch or pull request it pushed. ' +
        'Pass wait_minutes (up to 10) to wait for it to finish instead of checking again yourself.',
      parameters: params(
        {
          agent_id: { type: 'string', description: 'The agent id cursor_launch gave you, e.g. "bc-…".' },
          wait_minutes: { type: 'number', description: 'Wait up to this many minutes (0 to 10) for it to finish. Default: 0, just check.' },
        },
        ['agent_id'],
      ),
    },
  },
  label: () => 'Checking on the Cursor agent',
  run: async (a, ctx): Promise<ToolResult> => {
    if (!apiKey()) return noKeyResult();
    const id = str(a.agent_id);
    if (!validId(id)) throw new Error('Pass the agent id cursor_launch gave you (it looks like "bc-…").');
    const waitMs = Math.min(MAX_WAIT_MINUTES, Math.max(0, Number(a.wait_minutes) || 0)) * 60_000;
    const until = Date.now() + waitMs;
    let { agent, run } = await loadAgent(id);
    while (run && ACTIVE_RUN.includes(run.status) && Date.now() + STATUS_POLL_MS <= until) {
      ctx.progress?.({ summary: `Cursor is still working (${run.status.toLowerCase().replace(/_/g, ' ')})` });
      await sleep(STATUS_POLL_MS);
      ({ agent, run } = await loadAgent(id));
    }
    const { text, links } = describe(agent, run);
    const working = Boolean(run && ACTIVE_RUN.includes(run.status));
    const summary = !run ? 'No run yet' : working ? 'Still working' : run.status === 'FINISHED' ? 'Finished' : `Ended: ${run.status.toLowerCase()}`;
    return { output: text, summary, links };
  },
};

const cursorList: ToolDef = {
  schema: {
    type: 'function',
    function: {
      name: 'cursor_list',
      description: 'List the most recent Cursor cloud agents for this Cursor account (newest first), with their ids and status. Use cursor_status on one for its details.',
      parameters: params({ limit: { type: 'number', description: 'How many to list, 1 to 20. Default: 10.' } }, []),
    },
  },
  label: () => 'Listing Cursor agents',
  run: async (a): Promise<ToolResult> => {
    if (!apiKey()) return noKeyResult();
    const limit = Math.min(20, Math.max(1, Math.round(Number(a.limit) || 10)));
    const data = await cursorApi<{ items?: CursorAgent[] }>('GET', `/agents?limit=${limit}&includeArchived=false`);
    const items = data.items ?? [];
    if (!items.length) return { output: 'There are no Cursor agents on this account yet.', summary: 'No agents yet' };
    const lines = items.map((g) => `- ${g.id}: ${g.name ? scrub(g.name) : '(no name)'} — ${g.status ?? 'unknown'}${g.updatedAt ? `, updated ${g.updatedAt}` : ''}`);
    return {
      output: `Recent Cursor agents (newest first):\n${lines.join('\n')}`,
      summary: `${items.length} agent${items.length === 1 ? '' : 's'}`,
      links: items.filter((g) => g.url).slice(0, 5).map((g) => ({ title: g.name ? scrub(g.name) : g.id, url: g.url! })),
    };
  },
};

export const CURSOR_TOOLS: ToolDef[] = [cursorLaunch, cursorStatus, cursorList];
