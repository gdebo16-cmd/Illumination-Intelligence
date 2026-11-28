// @ts-expect-error - node:sqlite types
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { RETIRED_BOT_MODELS } from '@/config/umbra';

const DATA_DIR = path.join(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'dev.db'));
// `next build` loads this file in several worker processes at once, and each one sets up the tables
// below. Wait for another process to finish its change instead of failing with "database is locked".
db.exec('PRAGMA busy_timeout = 10000');

// Initialize tables if they don't exist (new databases get user_id from the start)
db.exec(`
  CREATE TABLE IF NOT EXISTS Conversation (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    user_id TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS Message (
    id TEXT PRIMARY KEY,
    conversationId TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversationId) REFERENCES Conversation(id) ON DELETE CASCADE
  );
`);

// Migration: databases created before multi-user support have no user_id column.
const conversationColumns = db
  .prepare('PRAGMA table_info(Conversation)')
  .all() as { name: string }[];

if (!conversationColumns.some((c) => c.name === 'user_id')) {
  db.exec('ALTER TABLE Conversation ADD COLUMN user_id TEXT');
}

// Optional: give old chats (which have no owner yet) to one user.
// Set LEGACY_CHAT_OWNER in .env.local to that user's id, restart once, then remove it.
const legacyOwner = process.env.LEGACY_CHAT_OWNER;
if (legacyOwner) {
  db.prepare('UPDATE Conversation SET user_id = ? WHERE user_id IS NULL').run(legacyOwner);
}

db.exec('CREATE INDEX IF NOT EXISTS idx_conversation_user ON Conversation (user_id, updatedAt)');

// Lumen's memory: facts it remembers about each profile. Conversation ids are TEXT (UUIDs) to
// match the Conversation table.
db.exec(`
  CREATE TABLE IF NOT EXISTS memories (
    id                     INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id                TEXT    NOT NULL,                 -- separates you and your wife
    fact                   TEXT    NOT NULL,                 -- one short, self-contained statement
    category               TEXT    NOT NULL DEFAULT 'other', -- profile | preference | project | people | other
    source_conversation_id TEXT,                             -- which chat it came from
    embedding              BLOB,                             -- Float32 bytes; NULL until embedded
    embedding_model        TEXT,                             -- re-embed everything if this changes
    use_count              INTEGER NOT NULL DEFAULT 0,
    last_used_at           TEXT,
    created_at             TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at             TEXT    NOT NULL DEFAULT (datetime('now')),
    deleted_at             TEXT                              -- soft delete so "forget" is reversible
  );

  CREATE INDEX IF NOT EXISTS idx_memories_user
    ON memories (user_id, deleted_at);

  -- How far extraction has read in each conversation (by Message rowid, since ids are UUIDs).
  CREATE TABLE IF NOT EXISTS memory_extractions (
    conversation_id TEXT    PRIMARY KEY,
    last_row_id     INTEGER NOT NULL,
    processed_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

// What each chat remembers of itself (lib/chat-memory.ts). `chat` is the same key photos use:
// "lumen:<conversation id>" or "umbra:<bot id>". Both tables are emptied for a chat when it is
// deleted or cleared.
db.exec(`
  -- The running summary of messages too old to send to the model, and how far each job has read
  -- (by message rowid).
  CREATE TABLE IF NOT EXISTS ChatMemory (
    chat          TEXT PRIMARY KEY,
    summary       TEXT    NOT NULL DEFAULT '',
    summary_upto  INTEGER NOT NULL DEFAULT 0,  -- messages up to this rowid are in the summary
    episodes_upto INTEGER NOT NULL DEFAULT 0,  -- messages up to this rowid are in ChatEpisode
    updatedAt     TEXT    NOT NULL
  );

  -- One row per exchange (what was asked, what was answered), with an embedding, so an old
  -- exchange can be found again when the talk comes back to it.
  CREATE TABLE IF NOT EXISTS ChatEpisode (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         TEXT    NOT NULL,
    chat            TEXT    NOT NULL,
    last_row_id     INTEGER NOT NULL,          -- rowid of the exchange's last message
    text            TEXT    NOT NULL,
    embedding       BLOB    NOT NULL,          -- Float32 bytes
    embedding_model TEXT    NOT NULL,
    createdAt       TEXT    NOT NULL           -- when the exchange happened
  );
  CREATE INDEX IF NOT EXISTS idx_chat_episode_user ON ChatEpisode (user_id, chat);
`);

// Prism: one row per picture. The picture itself is saved as data/prism/images/<id>.png.
// The prompt, style, seed and size are kept so a picture can be made again exactly.
db.exec(`
  CREATE TABLE IF NOT EXISTS PrismImage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    style TEXT NOT NULL DEFAULT 'none',
    seed INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    seconds REAL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_prism_user ON PrismImage (user_id, createdAt);
`);

// Umbra: the bots each profile creates, and one ongoing chat per bot.
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraBot (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    flame TEXT NOT NULL,
    personality TEXT NOT NULL DEFAULT '',
    purpose TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_bot_user ON UmbraBot (user_id, updatedAt);

  CREATE TABLE IF NOT EXISTS UmbraMessage (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bot_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_message_bot ON UmbraMessage (bot_id, createdAt);

  -- Stage 2: things a bot chose to remember with its "save note" tool. No longer written: notes
  -- now live in the memories table with a bot_id (moved over below).
  CREATE TABLE IF NOT EXISTS UmbraNote (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    content TEXT NOT NULL,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bot_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_note_bot ON UmbraNote (bot_id, createdAt);
`);

// Umbra stage 3: tasks a bot runs on its own, and the reports they leave in the inbox.
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraTask (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    schedule TEXT NOT NULL,          -- JSON, see config/umbra-schedule.ts
    enabled INTEGER NOT NULL DEFAULT 1,
    nextRunAt TEXT,                  -- ISO time; NULL = not scheduled
    lastRunAt TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (bot_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_task_due ON UmbraTask (enabled, nextRunAt);
  CREATE INDEX IF NOT EXISTS idx_umbra_task_bot ON UmbraTask (bot_id);

  CREATE TABLE IF NOT EXISTS UmbraRun (
    id TEXT PRIMARY KEY,
    task_id TEXT,
    bot_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,            -- running | done | error
    report TEXT,
    steps TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    startedAt TEXT NOT NULL,
    finishedAt TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_run_user ON UmbraRun (user_id, startedAt);
`);

// Stage 2 columns, added to databases made before tools existed:
//   UmbraBot.tools      which tools the bot may use (a JSON list of tool ids)
//   UmbraMessage.steps  the tool steps behind a reply (JSON), shown in the chat
const addColumn = (table: string, column: string, definition: string) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((c) => c.name === column)) return;
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  } catch (err) {
    // Another process (see busy_timeout above) added it between our check and our change: fine.
    if (!/duplicate column name/i.test((err as Error).message)) throw err;
  }
};
addColumn('UmbraBot', 'tools', "TEXT NOT NULL DEFAULT '[]'");
addColumn('UmbraMessage', 'steps', 'TEXT');

// Umbra stage 4: teams. A leader bot plus teammates (each with a role), and one team chat.
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraTeam (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    leader_id TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY (leader_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_team_user ON UmbraTeam (user_id, updatedAt);

  CREATE TABLE IF NOT EXISTS UmbraTeamMember (
    team_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (team_id, bot_id),
    FOREIGN KEY (team_id) REFERENCES UmbraTeam(id) ON DELETE CASCADE,
    FOREIGN KEY (bot_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS UmbraTeamMessage (
    id TEXT PRIMARY KEY,
    team_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    steps TEXT,
    createdAt TEXT NOT NULL,
    FOREIGN KEY (team_id) REFERENCES UmbraTeam(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_team_message ON UmbraTeamMessage (team_id, createdAt);
`);
// A task or report that belongs to a team (its bot_id is the team's leader).
addColumn('UmbraTask', 'team_id', 'TEXT');

// Memory shared between Lumen and the Flickers (lib/memory.ts). A fact with a bot_id is one
// Flicker's own note; without one, it's about the profile and every assistant with memory sees it.
addColumn('memories', 'bot_id', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_memories_bot ON memories (bot_id, deleted_at)');
// What was recalled for each chat's latest message, shown on the Memory page (lib/chat-memory.ts).
addColumn('ChatMemory', 'last_recall', 'TEXT');
addColumn('ChatMemory', 'last_recall_at', 'TEXT');
// Notes Flickers saved before this lived in UmbraNote: move them over once, keeping their dates.
if (db.prepare('SELECT 1 FROM UmbraNote LIMIT 1').get()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      INSERT INTO memories (user_id, bot_id, fact, category, source_conversation_id, created_at, updated_at)
        SELECT b.user_id, n.bot_id, n.content, 'other', 'umbra:' || n.bot_id,
               COALESCE(datetime(n.createdAt), datetime('now')), COALESCE(datetime(n.createdAt), datetime('now'))
        FROM UmbraNote n JOIN UmbraBot b ON b.id = n.bot_id;
      DELETE FROM UmbraNote;
    `);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// Prism image editing: was the picture made from words ('create') or by editing one ('edit'),
// and which Prism picture it was edited from (empty for an uploaded picture).
addColumn('PrismImage', 'mode', "TEXT NOT NULL DEFAULT 'create'");
addColumn('PrismImage', 'source_id', 'TEXT');
// Prism model switcher: which model painted the picture (an id from config/prism-models.ts).
// Every picture from before the switcher was made with FLUX.2 Klein.
addColumn('PrismImage', 'model', "TEXT NOT NULL DEFAULT 'flux2-klein'");
// What the model's prompt expander turned the prompt into (empty when it wasn't used).
addColumn('PrismImage', 'expanded_prompt', 'TEXT');
addColumn('UmbraRun', 'team_id', 'TEXT');

// Flickers set to a model that has left the list move to the one that replaced it.
for (const [retired, replacement] of Object.entries(RETIRED_BOT_MODELS)) {
  db.prepare('UPDATE UmbraBot SET model = ? WHERE model = ?').run(replacement, retired);
}
// Helper and tutor Flickers must not use the Alienware coding models (Saunter / Coder mode stay there).
db.prepare("UPDATE UmbraBot SET model = 'gemma4:12b' WHERE mode != 'coder' AND (model = 'primary-80b' OR model = 'assist-30b')").run();

// Code helper: the one project folder a bot may look at, and whether it may change files without asking.
addColumn('UmbraBot', 'code_folder', "TEXT NOT NULL DEFAULT ''");
addColumn('UmbraBot', 'code_auto', 'INTEGER NOT NULL DEFAULT 0');
// "Think before answering": the bot reasons step by step first, and the chat shows its thinking.
addColumn('UmbraBot', 'think', 'INTEGER NOT NULL DEFAULT 0');
// Code tutor (/umbra/tutor): each project you study is a bot of kind 'tutor', with its own chat.
// Its folder is code_folder; notes_file is the project's notes (like AGENTS.md), '' to look for one.
addColumn('UmbraBot', 'kind', "TEXT NOT NULL DEFAULT 'flicker'");
addColumn('UmbraBot', 'notes_file', "TEXT NOT NULL DEFAULT ''");
// Which side of Umbra a Flicker belongs to: 'helper' (everyday) or 'coder' (config/umbra.ts BotMode).
addColumn('UmbraBot', 'mode', "TEXT NOT NULL DEFAULT 'helper'");
// The Code tutor's learning log: per project, what you understand ('understood') and what is still
// fuzzy ('fuzzy'), one row per topic. Kept apart from the shared Memory facts. lib/umbra/tutor.ts
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraLearning (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    topic TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL,
    FOREIGN KEY (bot_id) REFERENCES UmbraBot(id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_umbra_learning_topic ON UmbraLearning (bot_id, topic);
`);
// Changes the Code helper suggested, waiting for (or after) your OK. lib/umbra/code.ts
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraCodeEdit (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    root TEXT NOT NULL,
    path TEXT NOT NULL,
    find_text TEXT NOT NULL,
    replace_text TEXT NOT NULL,
    diff TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// Prism videos: one row per video made from a picture. The files are data/prism/videos/<id>.mp4
// and <id>.png (the starting picture, shown before the video plays).
// status: 'working' while it's being made, then 'done' or 'failed' (with the reason in error).
// seconds is how long the GPU took, which is what the length picker's time estimates average.
db.exec(`
  CREATE TABLE IF NOT EXISTS PrismVideo (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    image_id TEXT,
    prompt TEXT NOT NULL,
    length TEXT NOT NULL,
    frames INTEGER NOT NULL,
    seed INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'working',
    error TEXT,
    seconds REAL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_prism_video_user ON PrismVideo (user_id, createdAt);
`);
// Which video model made it (config/prism-video-models.ts; empty means the 5B, the only one
// there was at first), and whether it started from a picture ('image') or from words ('text').
addColumn('PrismVideo', 'model', 'TEXT');
addColumn('PrismVideo', 'mode', "TEXT NOT NULL DEFAULT 'image'");
// A smoothed copy ("Smooth" on a finished video: RIFE doubles its frames) names the video it
// was made from; empty for every other video.
addColumn('PrismVideo', 'smooth_of', 'TEXT');

// Photos attached to chat messages (Lumen and Umbra). The files are data/chat-images/<id>.jpg.
// `chat` says which chat a photo belongs to ("lumen:<conversation id>" or "umbra:<bot id>"), so
// its files can be removed when that chat is deleted. lib/chat-images.ts
db.exec(`
  CREATE TABLE IF NOT EXISTS ChatImage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    chat TEXT NOT NULL,
    createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_chat_image_chat ON ChatImage (chat);
`);
// The photos sent with a message: a JSON list of ChatImage ids (empty for most messages).
addColumn('Message', 'images', 'TEXT');
addColumn('UmbraMessage', 'images', 'TEXT');
// A Flicker's reply: the short log of what it did for it (files read, edits made, commands run),
// read back with the reply in later turns and saved with it for recall (lib/chat-memory.ts).
addColumn('UmbraMessage', 'work_log', 'TEXT');
// Why a reply is waiting for the user to say continue (shown as a Continue button in the chat).
addColumn('UmbraMessage', 'continue_reason', 'TEXT');
// Threads: a Flicker can have several conversations besides its main, ongoing chat
// (lib/umbra/threads.ts). A message with no thread_id belongs to the main chat, as every message
// did before threads existed.
addColumn('UmbraMessage', 'thread_id', 'TEXT');
db.exec(`
  CREATE TABLE IF NOT EXISTS UmbraThread (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_umbra_thread_bot ON UmbraThread (bot_id, updatedAt);
  CREATE INDEX IF NOT EXISTS idx_umbra_message_thread ON UmbraMessage (bot_id, thread_id, createdAt);
`);

// Astra: the fonts each profile makes. `glyphs` will hold the drawn letters as JSON
// (empty for now; the drawing pad fills it in later).
db.exec(`
  CREATE TABLE IF NOT EXISTS AstraFont (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    glyphs TEXT NOT NULL DEFAULT '{}',
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_astra_font_user ON AstraFont (user_id, updatedAt);
`);
// How thick a font's pen strokes are (config/astra.ts DEFAULT_PEN_WIDTH for fonts made before this).
addColumn('AstraFont', 'pen_width', 'INTEGER NOT NULL DEFAULT 60');

// Artifacts: the Markdown documents Lumen and Umbra write (a <document> block in a reply, or a
// .md file a Flicker writes in Refract). One row per document; writing it again with the same
// title, in the same chat, updates it. See lib/artifacts.ts.
db.exec(`
  CREATE TABLE IF NOT EXISTS Artifact (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    app TEXT NOT NULL,               -- lumen | umbra
    kind TEXT NOT NULL,              -- document (a <document> block) | file (a .md file in Refract)
    source_kind TEXT NOT NULL,       -- chat (Lumen) | bot | team (Umbra)
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    updatedAt TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_artifact_key ON Artifact (user_id, app, source_kind, source_id, kind, title);
  CREATE INDEX IF NOT EXISTS idx_artifact_user ON Artifact (user_id, app, updatedAt);
  -- One-time jobs that have run, e.g. 'lumen-backfill' (see backfillOnce in lib/artifacts.ts).
  CREATE TABLE IF NOT EXISTS ArtifactMeta (key TEXT PRIMARY KEY);
`);
// What an artifact is: markdown (a document), html (a web page), svg (an image) or code, and the
// code's language. Artifacts saved before these existed are all Markdown.
addColumn('Artifact', 'format', "TEXT NOT NULL DEFAULT 'markdown'");
addColumn('Artifact', 'language', "TEXT NOT NULL DEFAULT ''");

export default db;