// Umbra settings: the flame avatars and the models a bot can think with.
// Safe to import from both the browser and the server.

import flameClips from './flame-clips.json';

// The eight flame spirits, cut from assets/flicker-idle.mp4 by scripts/make-flame-sprites.py.
const FLAMES = [
  { id: 'violet', name: 'Violet', color: '#a77bff' },
  { id: 'cyan', name: 'Cyan', color: '#4fe3f0' },
  { id: 'amber', name: 'Amber', color: '#ffb547' },
  { id: 'jade', name: 'Jade', color: '#5fe0a8' },
  { id: 'rose', name: 'Rose', color: '#ff6fd8' },
  { id: 'ember', name: 'Ember', color: '#ff5a5a' },
  { id: 'azure', name: 'Azure', color: '#5b7bff' },
  { id: 'pearl', name: 'Pearl', color: '#e8e8f0' },
] as const;


// ------------------------------------------------------------------ shapes and colors
//
// What you pick for a Flicker: one of six shapes, and any color.
// Every shape has a white (pearl) picture (the "clean palette"); the app tints it with your color in
// the browser, so no extra pictures are needed per color. 'art' is the picture's file name in
// public/umbra/flames: a square 512x512 still (.png) and a resting animation (.avif and .webp).
// Gabriel designed the six shapes and Art drew them and their idle loops (droplet bubbles, sprout
// pollen, star sparkles, gem glints, flame embers). `words` is how the Flicker is told what it looks like.
export const SHAPES = [
  { id: 'flame', name: 'Flame', art: 'flame', words: 'flame spirit' },
  { id: 'droplet', name: 'Droplet', art: 'droplet', words: 'water droplet spirit' },
  { id: 'sprout', name: 'Sprout', art: 'sprout', words: 'leaf sprout spirit' },
  { id: 'star', name: 'Star', art: 'star', words: 'star spirit' },
  { id: 'gem', name: 'Gem', art: 'gem', words: 'crystal gem spirit' },
  { id: 'wispy-flame', name: 'Wispy flame', art: 'wispy-flame', words: 'wispy shadow flame spirit' },
] as const;

// Shape ids saved before the shapes got their final names. A Flicker saved as "leaf#aabbcc" is a
// Sprout now, "stone" a Gem and "umbra" a Wispy flame. They are not offered in the picker.
const SHAPE_ALIASES: Record<string, string> = { leaf: 'sprout', stone: 'gem', umbra: 'wispy-flame' };

// The color a new Flicker starts with, and the color of an untinted (white) one.
export const DEFAULT_FLAME_COLOR = '#a77bff';
const WHITE = '#e8e8f0';

// A Flicker's look is saved as one short piece of text in its "flame" setting:
//   "star#ff8800"  a shape in a color you picked      (what the picker saves)
//   "star"         a shape left white
//   "#ff8800"      a flame in a color you picked
//   "violet"       one of the eight original flames, drawn with its own full-color pictures
//                  (Flickers made before the shape picker keep looking exactly as they did)
//   "halo:<id>#ff8800"  an animation made in Halo ("Add to Umbra"), saved under that id
//                  (features/umbra/server/looks.ts); the color is its accent color, the animation has its own
function read(flame: unknown): { shape: (typeof SHAPES)[number]; original?: (typeof FLAMES)[number]; tint?: string; halo?: string } | null {
  const halo = typeof flame === 'string' ? /^halo:([0-9a-f]{32})(#[0-9a-f]{6})$/i.exec(flame) : null;
  if (halo) return { shape: SHAPES[0], tint: halo[2].toLowerCase(), halo: halo[1].toLowerCase() };
  // Shape ids are lowercase words, joined by hyphens ("wispy-flame").
  const parts = typeof flame === 'string' ? /^([a-z]+(?:-[a-z]+)*)?(#[0-9a-f]{6})?$/i.exec(flame) : null;
  if (!parts || (!parts[1] && !parts[2])) return null;
  const tint = parts[2]?.toLowerCase();
  const original = tint ? undefined : FLAMES.find((f) => f.id === parts[1]);
  if (original) return { shape: SHAPES[0], original };
  const id = parts[1] ? (SHAPE_ALIASES[parts[1]] ?? parts[1]) : undefined;
  const shape = id ? SHAPES.find((s) => s.id === id) : SHAPES[0];
  return shape ? { shape, tint } : null;
}

/** True for any look the app knows how to draw. */
export const isFlame = (flame: unknown): flame is string => read(flame) !== null;
/** The shape's id, e.g. 'star' (the eight original flames are all 'flame'). */
export const flameShape = (flame: string): string => (read(flame)?.shape ?? SHAPES[0]).id;
/** The color you picked, when the white picture should be tinted; nothing for white, an original flame or a Halo look. */
export const flameTint = (flame: string): string | undefined => {
  const look = read(flame);
  return look?.halo ? undefined : look?.tint;
};
/** The saved animation's id, for a look made in Halo; nothing for any other look. */
export const haloLook = (flame: string): string | undefined => read(flame)?.halo;
/** The look to save for an animation made in Halo. */
export const makeHaloLook = (id: string, color: string) => `halo:${id}${color.toLowerCase()}`;
/** The accent color that goes with a look (buttons, borders, glow). */
export function flameColor(flame: string): string {
  const look = read(flame);
  return look?.tint ?? look?.original?.color ?? (look ? WHITE : DEFAULT_FLAME_COLOR);
}
/** The saved text for a shape in a color. */
export const makeFlame = (shapeId: string, color: string) => `${shapeId}${color.toLowerCase()}`;
/** What the Flicker is told it looks like, e.g. "violet flame spirit" or "water droplet spirit". */
export function flameWords(flame: string): string {
  const look = read(flame);
  if (look?.halo) return 'glowing spirit with tiny eyes';
  if (look?.original) return `${look.original.id} flame spirit`;
  return (look?.shape ?? SHAPES[0]).words;
}

// The picture file (without its ending) a look is drawn from.
const flameArt = (flame: string): string => {
  const look = read(flame);
  return look?.original?.id ?? (look?.shape ?? SHAPES[0]).art;
};

// A flicker's pictures. 'idle' is the resting animation; 'dance' plays while its bot is working.
// Each animation comes as a small .avif (what phones load) and a .webp for older browsers.
// The .png is the still picture.
export type FlameClip = 'idle' | 'dance';
export const flameStill = (flame: string) => `/umbra/flames/${flameArt(flame)}.png`;
export const flameAnimation = (flame: string, clip: FlameClip = 'idle') => {
  const file = `/umbra/flames/${flameArt(flame)}${clip === 'dance' ? '-dance' : ''}`;
  return { avif: `${file}.avif`, webp: `${file}.webp` };
};
// Width of a flicker picture for each pixel of height. The eight original flames are tall (161x246);
// the six shapes are square (512x512).
const FLAME_ASPECT = flameClips.width / flameClips.height;
export const flameAspect = (flame: string): number => (read(flame)?.original ? FLAME_ASPECT : 1);
/** True when this look has a resting animation (all eight original flames and all six shapes do). */
export const hasAnimation = (flame: string) => {
  const art = flameArt(flame);
  return FLAMES.some((f) => f.id === art) || SHAPES.some((s) => s.art === art);
};
// True once a dance clip has been made for this look (the script fills in the list).
// Until then the app makes the resting animation hop and sway instead.
export const hasDanceClip = (flame: string) => (flameClips.dance as string[]).includes(flameArt(flame));
// Local models a bot can use. All of them can use tools (needed from Stage 2 on).
// The first one is the default for new bots.
export const BOT_MODELS = [
  { id: 'gemma4:12b', name: 'Big Brain Fish: Very Smart' },
  { id: 'qwen3.5:9b', name: 'Small Town Fish: Fast as Fish boi' },
  { id: 'qwen2.5-coder:7b', name: 'Pond Fish: quick code' },
  { id: 'gpt-oss:20b', name: 'Big City Fish: multi-task (Heavy)' },
  { id: 'devstral-small-2:24b', name: 'Harbor Fish: project code (Heavy)' },
  { id: 'qwen3-coder:30b', name: 'Deep Sea Fish: tough code (Heavy, Slow)' },
  // Not a model: the app picks one of the fish above for each message (core/models/auto-model.ts).
  // Last in the list so new Flickers still start on the first model.
  { id: 'auto', name: 'Auto: picks a fish for each message' },
  // Runs on Ollama's servers, not here (core/models/cloud-model.ts): the chat leaves the house and costs a little.
  { id: 'cloud', name: 'Cloud Fish: huge models, online (costs a little)' },
  // The biggest cloud model, only ever used by a Flicker set to it here (core/models/catalog.ts, KIMI_MODEL).
  { id: 'kimi-k3.1-pro', name: 'Kimi Fish: the biggest brain, online (pricier, only when picked)' },
  // Claude (core/models/claude.ts; the same two as CLAUDE_MODELS in core/models/catalog.ts): online, paid from
  // the Claude plan's monthly API credit, with its own monthly limit (core/models/cloud-budget.ts, "claude").
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet: sharpest, online (uses your Claude credit)' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku: quick and cheap, online (uses your Claude credit)' },
] as const;

export const isBotModel = (id: unknown): boolean => BOT_MODELS.some((m) => m.id === id);

// Models that used to be in the list, and the one that took each one's place. A Flicker still set
// to an old model is moved to the new one when the app starts (core/db/db.ts), so it keeps working
// and its settings can still be saved.
export const RETIRED_BOT_MODELS: Record<string, string> = {
  'qwen3:14b': 'gemma4:12b', // the old Big Brain Fish
  'qwen3:8b': 'qwen3.5:9b', // Quick Chatter Fish
  'llama3.1:8b': 'qwen3.5:9b', // Little Chatter Fish
};

// Tools a bot can be given (Stage 2). The creator shows these as checkboxes.
// The code behind each one lives in features/umbra/server/tools.ts.
export const BOT_TOOLS = [
  { id: 'datetime', name: 'Date & time', description: 'Knows today’s date and time, and counts days until a date.' },
  { id: 'calculator', name: 'Calculator', description: 'Does exact math.' },
  { id: 'research', name: 'Research', description: 'Does multi-step web research in one go: several searches, reads the best pages, and answers with cited sources.' },
  { id: 'web_search', name: 'Web search', description: 'Searches the web (through SearXNG on your PC).' },
  { id: 'read_webpage', name: 'Read web page', description: 'Opens a link and reads the page.' },
  { id: 'make_image', name: 'Make image', description: 'Paints a picture with Prism, choosing the painter (Qwen, Quicksketch or Precision) for the job.' },
  { id: 'creator', name: 'Creator tools', description: 'Edits your Prism pictures, looks up your pictures, fonts and styles, and has the code model write creative code (Lottie, SVG, shaders) as text. No files or repos.' },
  { id: 'eclipse', name: 'Eclipse 3D', description: 'Prism → Eclipse → Blender: paint or pick a picture (make_image or list_creations), make_figure turns it into a 3D figure, get_figure waits until it is done, then blender_run cleans up and exports a .glb. Custom Blender scripts wait for your OK.' },
  { id: 'notes', name: 'Memory', description: 'Looks up what it already knows about you, and Remembers things about you between chats on its own, and shares what it learns about you with Lumen and your other Flickers.' },
  { id: 'code', name: 'Code helper', description: 'Reads and searches one project folder, and suggests changes for you to approve.' },
  // The Coder side's computer access (features/umbra/server/host-tools.ts): the REAL Raider, with risky commands waiting for your OK.
  { id: 'host', name: 'Raider computer', description: 'Runs PowerShell commands, reads, lists, writes and edits files, and runs git on the real Raider PC. Risky things (deleting, installs, git push, killing programs, system changes) wait for your approval first.' },
  { id: 'host_ops', name: 'Prod control', description: 'Pulls main, builds, and restarts the live app after you approve.' },
  // Hands coding jobs to Cursor's cloud agents (features/umbra/server/cursor-agents.ts). Off until you switch it on for a Flicker.
  { id: 'cursor', name: 'Cursor agents', description: 'Hands a coding job on a GitHub repo to a Cursor cloud agent after you approve, then checks on it and reads back its summary, branch and pull request. Needs CURSOR_API_KEY in apps/suite/.env.' },
  // Only the Code tutor has this one (features/umbra/server/tutor.ts): read files, see what changed, read the project's notes. It changes nothing.
  { id: 'tutor', name: 'Code reading', description: 'Reads and searches the project, shows what recent changes did, and reads the project’s notes. Never changes anything.' },
] as const;

export type ToolId = (typeof BOT_TOOLS)[number]['id'];
export const isToolId = (id: unknown): id is ToolId => BOT_TOOLS.some((t) => t.id === id);

// Coding moved out of everyday Flickers and into the Code tutor (/umbra/tutor). These tools are
// switched off and left out of the Flicker form; their code stays so they can come back later.
// Everyday (assistant) Flickers also never launch Cursor cloud agents: that is coding work too.
export const PARKED_TOOL_IDS: ToolId[] = ['code', 'host_ops', 'host', 'cursor'];
// The tools the Code tutor has, and nothing else.
export const TUTOR_TOOL_IDS: ToolId[] = ['tutor'];
/** The tools an everyday Flicker can be given: what the Flicker form shows as switches. */
export const EVERYDAY_TOOLS = BOT_TOOLS.filter((t) => !PARKED_TOOL_IDS.includes(t.id) && !TUTOR_TOOL_IDS.includes(t.id));
// Shown as switches, but off until you turn them on for a Flicker (they reach outside the PC).
export const OFF_BY_DEFAULT_TOOL_IDS: ToolId[] = [];
// New Flickers start with the everyday tools on, except the off-by-default ones.
export const DEFAULT_TOOL_IDS: ToolId[] = EVERYDAY_TOOLS.map((t) => t.id).filter((id) => !OFF_BY_DEFAULT_TOOL_IDS.includes(id));
// The Code tutor's look: a sprout, for growing what you know.
export const TUTOR_FLAME = 'sprout#5fe0a8';

// Limits for the bot form.
export const BOT_LIMITS = { name: 40, personality: 2000, purpose: 1000 };

// ------------------------------------------------------------------ Helper / Coder
// Umbra has two sides (the switch at the top of its side panel). Helper is everything above. Coder
// is only for coding Flickers: they look like a Halo Lottie, think with the two local coding
// models (features/umbra/server/coder-model.ts), and have just the Raider computer tools (features/umbra/server/host-tools.ts) and Memory.
// (The Refract virtual machine and its workshop tools were removed on 2026-11-28.)
export type BotMode = 'helper' | 'coder';
export const isBotMode = (m: unknown): m is BotMode => m === 'helper' || m === 'coder';
export const CODER_MODELS = [
  { id: 'primary-80b', name: 'Primary 80B: deep work' },
  { id: 'assist-30b', name: 'Assist 30B: quick fixes' },
] as const;
export const isCoderModel = (id: unknown): boolean => CODER_MODELS.some((m) => m.id === id);
// What a Coder Flicker can be set to: the two Alienware models above, or Claude (core/models/claude.ts),
// which is online and paid from the Claude plan's monthly credit. isCoderModel stays Alienware-only:
// it decides where a request is sent.
export const CODER_MODEL_CHOICES: readonly { id: string; name: string }[] = [
  ...CODER_MODELS,
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet: complex jobs, online (uses your Claude credit)' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku: quick and cheap, online (uses your Claude credit)' },
];
export const isCoderChoice = (id: unknown): boolean => CODER_MODEL_CHOICES.some((m) => m.id === id);
export const CODER_TOOL_IDS: ToolId[] = ['host', 'notes'];
export const CODER_TOOLS = BOT_TOOLS.filter((t) => CODER_TOOL_IDS.includes(t.id));

// The Checklist queue's engine: 'aider' = Umbra plans, Aider (80B architect + editor) builds, Umbra gates
// (features/umbra/server/aider-engine.ts); 'umbra' = the older Umbra tool loop, one chat run per item.
export const CODER_ENGINE: 'aider' | 'umbra' = 'aider';
export const AIDER_EXE = 'C:\\Users\\gdebo\\.local\\bin\\aider.exe';
export const AIDER_TIMEBOX_MIN = 45;
