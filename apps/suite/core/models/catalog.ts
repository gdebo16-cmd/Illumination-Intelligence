// The Alienware's two coding models (Umbra's Coder side). isCoderModel decides where a request is sent.
export const CODER_MODELS = [
  { id: 'primary-80b', name: 'Primary 80B: deep work' },
  { id: 'assist-30b', name: 'Assist 30B: quick fixes' },
] as const;
export const isCoderModel = (id: unknown): boolean => CODER_MODELS.some((m) => m.id === id);

// Models that have left the lists, and the one that replaced each. Flickers still set to an old one
// are moved over when the database opens (core/db/db.ts).
export const RETIRED_BOT_MODELS: Record<string, string> = {
  'qwen3:14b': 'gemma4:12b', // the old Big Brain Fish
  'qwen3:8b': 'qwen3.5:9b', // Quick Chatter Fish
  'llama3.1:8b': 'qwen3.5:9b', // Little Chatter Fish
};

export const PAGE_MODELS = {
    chat: [
        // Fun names say what each is for; "heavy" ones nearly fill (or overflow) the 16 GB card.
        { id: 'gemma4:12b', name: 'Big Brain Fish: Very Smart' },
        { id: 'qwen3.5:9b', name: 'Small Town Fish: Fast as Fish boi' },
        { id: 'qwen2.5-coder:7b', name: 'Pond Fish: quick code' },
        { id: 'gpt-oss:20b', name: 'Big City Fish: multi-task (Heavy)' },
        { id: 'devstral-small-2:24b', name: 'Harbor Fish: project code (Heavy)' },
        { id: 'qwen3-coder:30b', name: 'Deep Sea Fish: tough code (Heavy, Slow)' },
    ],
    images: [
    ],

  } as const;
  
// "Auto" in Lumen's picker: the app chooses one of the local chat models above for each message
// (core/models/auto-model.ts). It is not a real model, so it is never sent to Ollama.
export const AUTO_MODEL = 'auto';

// "Cloud Fish": big models that run on Ollama's servers, not on this machine (core/models/cloud-model.ts).
// The chat leaves the house and is paid from the Ollama subscription's monthly allowance.
// The app chooses between two for each message: `strong` (GLM-5.3) for code, involved questions
// and working Flickers; `everyday` (GLM-5.3 Flash, about a tenth of the price) for the rest, and
// for anything with photos, because GLM-5.3 can't see them. Auto may choose these too.
export const CLOUD_MODEL = 'cloud';
export const CLOUD_MODELS = { strong: 'glm-5.3', everyday: 'glm-5.3-flash' } as const;
// Kimi K3.1 Pro: the biggest and priciest (several times GLM-5.3). Its own entry in the pickers,
// used only when someone picks it by name: Auto and Cloud Fish never choose it.
export const KIMI_MODEL = 'kimi-k3.1-pro';
export const KIMI_LABEL = 'Kimi Fish: the biggest brain, online (pricier, only when picked)';
// Claude (core/models/claude.ts): Anthropic's models, paid from the Claude plan's monthly API credit.
// Only used by a Flicker set to one by name; Auto and Cloud Fish never choose them.
export const CLAUDE_MODELS = [
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet: sharpest, online (uses your Claude credit)' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku: quick and cheap, online (uses your Claude credit)' },
] as const;
export const isClaudeModel = (modelId: string) => modelId.startsWith('claude-');
// Which Claude Console workspace the requests belong to (it looks like "wrkspc_..."; Console > Workspaces).
// Needed when the API key isn't tied to one workspace. It is a label, not a secret. ANTHROPIC_WORKSPACE_ID
// in apps/suite/.env wins over this when set.
export const CLAUDE_WORKSPACE_ID = 'wrkspc_01WedfMiReM5iv5SpHtqG4BN';
// Every cloud model the app knows, with its short name. Mistral Large 4 was the old everyday one:
// kept so older replies still say who answered.
const CLOUD_NAMES: Record<string, string> = {
  'glm-5.3': 'GLM-5.3',
  'glm-5.3-flash': 'GLM-5.3 Flash',
  'kimi-k3.1-pro': 'Kimi K3.1 Pro',
  'mistral-large-4': 'Mistral Large 4',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
};
// How much of a chat a cloud model reads word for word, in characters (about 60,000 tokens). Far
// more than a local model's window, but the whole of it is sent, and paid for, with every message:
// about 1¢ a message on GLM-5.3 Flash, 8¢ on GLM-5.3, 12¢ on Kimi. Older parts are still covered by
// the chat's summary and recall (core/chat/chat-memory.ts), as for local models.
export const CLOUD_HISTORY_CHARS = 240_000;
// Cloud models that can't look at pictures (Ollama's cloud list doesn't tag them "vision").
const BLIND_CLOUD_MODELS: readonly string[] = ['glm-5.3'];
export const CLOUD_LABEL = 'Cloud Fish: huge models, online (costs a little)';
export const isCloudModel = (modelId: string) => modelId === CLOUD_MODEL || modelId in CLOUD_NAMES;
// The local model for the work around a cloud chat (memory, summaries), which never goes online.
export const BACKGROUND_MODEL = 'qwen3.5:9b';
export const localOnly = (modelId: string) => (isCloudModel(modelId) || isCoderModel(modelId) ? BACKGROUND_MODEL : modelId);
export type LocalModelId = (typeof PAGE_MODELS.chat)[number]['id'];
/** What Lumen's picker lists: Auto first (the default), then each local model to pick by hand. */
export const LUMEN_MODELS: readonly { id: string; name: string }[] = [
  { id: AUTO_MODEL, name: 'Auto: picks a fish for you' },
  ...PAGE_MODELS.chat,
  { id: CLOUD_MODEL, name: CLOUD_LABEL },
  { id: KIMI_MODEL, name: KIMI_LABEL },
];
/** A model's short name, e.g. "Pond Fish", for the note under a reply that says who answered. */
export const shortModelName = (modelId: string) =>
  CLOUD_NAMES[modelId] ?? PAGE_MODELS.chat.find((m) => m.id === modelId)?.name.split(':')[0] ?? modelId;

  export type PageType = keyof typeof PAGE_MODELS;
  export type ModelItem = (typeof PAGE_MODELS)[PageType][number];

// Models that can look at pictures. The "add a photo" button in Lumen and in a Flicker's chat only
// shows while one of these is the model in use. Add a model's id here when you install one that
// can see images (Ollama lists "vision" for it in `ollama show <model>`).
const VISION_MODELS: readonly string[] = ['gemma4:12b', 'qwen3.5:9b', 'devstral-small-2:24b'];
// Auto and Cloud Fish can always take a photo: they switch to a model that can see when one is
// attached. Cloud models can see, except the few in BLIND_CLOUD_MODELS.
export const canSeeImages = (modelId: string) =>
  modelId === AUTO_MODEL || (isCloudModel(modelId) && !BLIND_CLOUD_MODELS.includes(modelId)) || VISION_MODELS.includes(modelId);

// Models that can think a problem through before answering (Ollama lists "thinking" for them in
// `ollama show <model>`). A Flicker's "Think before answering" switch only works with these.
const THINKING_MODELS: readonly string[] = ['gemma4:12b', 'qwen3.5:9b', 'gpt-oss:20b'];
// On Auto the switch can stay on: it takes effect whenever Auto chooses a model that can think.
export const canThink = (modelId: string) => modelId === AUTO_MODEL || isCloudModel(modelId) || THINKING_MODELS.includes(modelId);

// "Thinking" models (Qwen 3, Gemma 4, GPT-OSS) reason privately before answering. For a bot (features/umbra/server/agent.ts) that's slow
// (20-90 s per step) and, in testing, often made them *describe* a tool instead of using it.
// So unless a bot has "Think before answering" switched on, it uses the quick, decisive mode:
// thinking off, or as low as the model allows.
export function thinkSetting(model: string, think: boolean): { think?: boolean | 'low' | 'medium' } {
  // GPT-OSS can't stop thinking; it takes an effort level instead of on/off.
  if (model.startsWith('gpt-oss')) return { think: think ? 'medium' : 'low' };
  // Cloud models all think, and thinking is billed, so it is always said outright.
  if (isCloudModel(model)) return { think };
  if (think) return { think: true };
  if (model.startsWith('qwen3') || model.startsWith('gemma4')) return { think: false };
  return {};
}

// The model Aegis asks to write up its suggestions, until you pick another on the page.
export const AEGIS_DEFAULT_MODEL = 'gemma4:12b';

// Photos in chat: how many one message can carry, and where the browser loads a saved one from.
export const MAX_PHOTOS = 4;
export const chatImageUrl = (id: string) => `/api/chat-images/${id}`;
