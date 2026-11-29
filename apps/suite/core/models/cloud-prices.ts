// What the online ("cloud") models cost, for the monthly cloud limit (core/models/cloud-budget.ts).
// These are estimates for the suite's own tally; the real bill comes from Comfy and Ollama.
// Check them now and then: prices change.

/** Comfy sells credits: this many to the dollar (November 2026). */
export const COMFY_CREDITS_PER_DOLLAR = 211;

/** Comfy credits for each Prism cloud job (November 2026; also in the notes in config/prism-*.ts). */
export const COMFY_CREDITS = {
  /** One Cloud Painting picture at 2K. */
  painting: 30.17,
  /** One second of Kling 3 video at 1080p, without sound. */
  'cloud-kling': 23.63,
  /** One second of Veo 3.1 video at 1080p, with sound. */
  'cloud-veo': 84.4,
} as const;

/**
 * Lumen's and Umbra's Cloud Fish, in dollars per million tokens (a token is about 3/4 of a word).
 * These are what the Cloud Fish limit and Auto's pacing (core/models/cloud-budget.ts, onPace) count
 * against the Ollama Pro plan's $60 of monthly usage credits. A model missing here counts as $0.
 * Thinking counts as output (it's in the reply's token count).
 */
export const CLOUD_FISH_PRICES: Record<string, { input: number; output: number }> = {
  // From ollama.com/pricing (November 2026). Ollama also lists a cheaper "cached input" price
  // (kimi $0.20, mistral $0.07), but its replies don't say how much of a prompt was cached, so
  // every prompt token is counted at the full input price. The tally may run a little high: safe.
  'glm-5.3': { input: 1.4, output: 4.4 }, // hard messages and working Flickers
  'glm-5.3-flash': { input: 0.15, output: 0.5 }, // everyday, and anything with photos
  'kimi-k3.1-pro': { input: 2.0, output: 10.0 }, // only when picked by name
  'mistral-large-4': { input: 0.7, output: 2.1 }, // the old everyday model
};

/**
 * Claude (core/models/claude.ts), in dollars per million tokens, from platform.claude.com's pricing
 * page (November 2026). These count against the "claude" limit below. Haiku costs more for a
 * prompt over 100,000 tokens (`long`). Thinking counts as output.
 */
export const CLAUDE_PRICES: Record<string, { input: number; output: number; long?: { overTokens: number; input: number; output: number } }> = {
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { overTokens: 100_000, input: 0.5, output: 2.5 } },
};

/**
 * Each pot's monthly limit, in dollars, until one is set (PUT /api/cloud-spending; it's saved in
 * the database and wins over these). chat = Cloud Fish (the Ollama subscription's monthly
 * allowance); prism = Prism's cloud models (Comfy credits, 0 = switched off); claude = Claude for
 * Flickers (the $100 of API credit that comes with the Claude Max plan each month).
 */
export const DEFAULT_MONTHLY_LIMITS = { chat: 60, prism: 0, claude: 100 } as const;
