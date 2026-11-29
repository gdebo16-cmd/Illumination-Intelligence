// core/models/cloud-model.ts - "Cloud Fish": big models that run on Ollama's servers instead of this
// machine's graphics card. Far larger than anything the card can hold, but the conversation
// leaves the house and it's paid for from the Ollama subscription's monthly allowance.
//
// It's used when someone picks Cloud Fish by hand (Lumen's picker, or a Flicker's Brain), and
// Auto may choose it too (autoCloudModel): for hard messages and working Flickers, while spending
// is on pace for the month (core/models/cloud-budget.ts) and the cloud can be reached.
//
// Ollama's cloud speaks the same /api/chat format as the local Ollama, so the rest of the app
// builds a request the usual way and cloudChat() sends it. Cloud requests skip the GPU queue:
// they use none of this machine's graphics memory.
//
// Setup: make a key at ollama.com/settings/keys and put it in apps/suite/.env as
//   OLLAMA_API_KEY=...
// then restart the app. The background work around a chat (memory, summaries) stays on a local
// model (core/models/catalog.ts, localOnly).

import 'server-only';
import { CLOUD_MODELS } from '@/core/models/catalog';
import { looksLikeCode } from '@/core/models/auto-model';
import { CLOUD_FISH_PRICES } from '@/core/models/cloud-prices';
import { limitProblem, onPace, record } from '@/core/models/cloud-budget';

const CLOUD_URL = (process.env.OLLAMA_CLOUD_URL ?? 'https://ollama.com').replace(/\/+$/, '');

export interface CloudInput {
  /** What the person wrote. */
  prompt: string;
  /**
   * A Flicker doing real work: thinking is switched on, or it has the code tools.
   * Those jobs go wrong in expensive ways, so they get the strong model.
   */
  working?: boolean;
  /** Photos in the chat: only a cloud model that can see them may answer (core/models/catalog.ts). */
  photos?: boolean;
  /**
   * The chat has grown past what a local model can read word for word. Auto may then move it to
   * the cloud's much bigger window, on the everyday model unless the message itself is hard.
   */
  long?: boolean;
}

const HARD_HINTS =
  /\b(why|explain|analy[sz]e|compare|plan|design|debug|prove|research|strategy|trade-?offs?|review|refactor|step[- ]by[- ]step)\b/i;

/** Code, a long or involved question, or a working Flicker: a job for a big model. */
const isHard = (input: CloudInput) =>
  Boolean(input.working) || looksLikeCode(input.prompt) || input.prompt.length > 600 || HARD_HINTS.test(input.prompt);

/**
 * Which cloud model answers: GLM-5.3 for hard jobs, GLM-5.3 Flash (about a tenth of the price) for
 * the rest, and always Flash when there are photos, since GLM-5.3 can't see. Kimi is never chosen
 * here: it's only used when picked by name (core/models/catalog.ts, KIMI_MODEL).
 */
export function pickCloudModel(input: CloudInput): string {
  if (input.photos) return CLOUD_MODELS.everyday;
  return isHard(input) ? CLOUD_MODELS.strong : CLOUD_MODELS.everyday;
}

const NOT_SET_UP = 'Cloud Fish isn’t set up yet. Add OLLAMA_API_KEY to apps/suite/.env and restart, or pick a local fish.';
const cloudKey = () => process.env.OLLAMA_API_KEY?.trim() || null;
/** Why Cloud Fish can't be used right now, or null when it can: no key, or the monthly limit is used up. */
export const cloudProblem = () => (cloudKey() ? limitProblem('chat') : NOT_SET_UP);

// After the cloud couldn't be reached (internet down, Ollama's servers busy), Auto stays local
// for a while instead of trying, and failing, on every message.
const STAY_LOCAL_MS = 5 * 60_000;
let unreachableUntil = 0;
/** Auto just tried the cloud and it didn't answer: stay local for the next few minutes. */
export const cloudFailed = () => {
  unreachableUntil = Date.now() + STAY_LOCAL_MS;
};

/**
 * Auto (Lumen, and Flickers set to Auto): the cloud model for this message, or null to stay on a
 * local fish. Chooses the cloud only for hard messages, working Flickers and chats too long for a
 * local window, and only while the key is set, the cloud has been answering, and this month's
 * spending is on pace.
 */
export function autoCloudModel(input: CloudInput): string | null {
  if (!cloudKey() || Date.now() < unreachableUntil || !(isHard(input) || input.long) || !onPace('chat')) return null;
  return pickCloudModel(input);
}

/** Send a chat request (the same body the local Ollama takes) to Ollama's cloud. */
export async function cloudChat(body: Record<string, unknown>): Promise<Response> {
  const key = cloudKey();
  if (!key) throw new Error(NOT_SET_UP);
  const overLimit = limitProblem('chat');
  if (overLimit) throw new Error(overLimit);
  let res: Response;
  try {
    res = await fetch(`${CLOUD_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
  } catch {
    cloudFailed();
    throw new Error('Couldn’t reach the cloud. Check the internet connection, or pick a local fish.');
  }
  if (res.status >= 500) cloudFailed(); // their servers are having trouble: Auto stays local a while
  if (res.status === 401 || res.status === 403) {
    throw new Error('The cloud turned the key down. Check OLLAMA_API_KEY in apps/suite/.env.');
  }
  if (res.ok) void recordCost(res.clone(), String(body.model ?? ''));
  return res;
}

/**
 * Write down what a reply cost (core/models/cloud-budget.ts), from the token counts Ollama puts at the end
 * of it. Reads a copy of the reply, in the background, so the chat isn't held up. Works for a
 * whole reply and for one sent in pieces (the counts are on the last piece).
 */
async function recordCost(copy: Response, model: string): Promise<void> {
  try {
    const text = await copy.text();
    const last = text.trim().split('\n').reverse().find((line) => line.includes('eval_count'));
    if (!last) return;
    const counts = JSON.parse(last) as { prompt_eval_count?: number; eval_count?: number };
    const price = CLOUD_FISH_PRICES[model] ?? { input: 0, output: 0 };
    const usd = ((counts.prompt_eval_count ?? 0) * price.input + (counts.eval_count ?? 0) * price.output) / 1_000_000;
    record('chat', usd, `Cloud Fish (${model})`);
  } catch (err) {
    console.warn('[cloud-model] couldn’t record what a reply cost', (err as Error)?.message);
  }
}
