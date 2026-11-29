// features/umbra/server/lumen-import.ts - copy a profile's Lumen conversations into threads of a Flicker.
//
// Project Twilight: the primary Flicker's chat takes over from Lumen chat. So nothing is lost,
// every Lumen conversation becomes a thread (features/umbra/server/threads.ts) of that Flicker:
//   - the thread keeps the conversation's id, title and dates, and each message keeps its id,
//     words, date and photos;
//   - the conversation's running summary, its saved exchanges (for recall) and how far it has
//     been read for facts come along, so the Flicker picks the chat up where Lumen left it.
// The Lumen tables (Conversation, Message) are only read, never changed: they stay as a backup.
//
// It is safe to run again: a conversation that was copied once is never copied twice (table
// UmbraLumenImport), even if its thread was deleted afterwards. Everything for one run happens in
// a single transaction, so a failure part-way leaves nothing half-copied.
//
// This file takes the database as an argument and imports nothing from the app, so it can be
// tried against a copy of the database before it touches the real one.

/** The few things used from node:sqlite's DatabaseSync. */
export interface SqlDb {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): { lastInsertRowid: number | bigint };
  };
}

/** How chats are named in the memory tables (core/chat/chat-images.ts chatKey). */
export interface ChatKeys {
  lumen(conversationId: string): string;
  thread(botId: string, threadId: string): string;
}

export interface LumenImportResult {
  /** Conversations copied into new threads. */
  threads: number;
  /** Messages copied. */
  messages: number;
  /** Conversations with no messages: nothing to copy, and not looked at again. */
  empty: number;
  /** Documents and files those conversations made, moved to the Flicker's Artifacts list. */
  artifacts: number;
}

export function importLumenChats(db: SqlDb, keys: ChatKeys, userId: string, botId: string): LumenImportResult {
  db.exec(`CREATE TABLE IF NOT EXISTS UmbraLumenImport (
    conversation_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    thread_id TEXT,
    importedAt TEXT NOT NULL
  )`);

  const result: LumenImportResult = { threads: 0, messages: 0, empty: 0, artifacts: 0 };
  const conversations = db
    .prepare(
      `SELECT c.id, c.title, c.createdAt, c.updatedAt FROM Conversation c
       WHERE c.user_id = ? AND NOT EXISTS (SELECT 1 FROM UmbraLumenImport i WHERE i.conversation_id = c.id)
       ORDER BY c.createdAt, c.rowid`,
    )
    .all(userId) as { id: string; title: string; createdAt: string; updatedAt: string }[];
  if (!conversations.length) return result;

  const now = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const conv of conversations) {
      const messages = db
        .prepare('SELECT rowid AS rid, id, role, content, createdAt, images FROM Message WHERE conversationId = ? ORDER BY rowid')
        .all(conv.id) as { rid: number; id: string; role: string; content: string; createdAt: string; images: string | null }[];
      if (!messages.length) {
        db.prepare('INSERT INTO UmbraLumenImport (conversation_id, bot_id, thread_id, importedAt) VALUES (?, ?, NULL, ?)').run(conv.id, botId, now);
        result.empty++;
        continue;
      }

      // The thread keeps the conversation's id, so it is easy to trace back.
      const threadId = conv.id;
      const created = conv.createdAt || messages[0].createdAt || now;
      db.prepare('INSERT INTO UmbraThread (id, bot_id, user_id, title, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').run(
        threadId, botId, userId, (conv.title || 'Chat').slice(0, 80), created, conv.updatedAt || messages[messages.length - 1].createdAt || created,
      );

      // Copy the messages in order, remembering where each one landed. The memory tables point
      // at messages by their row number, and the copies get new row numbers.
      const landed: { from: number; to: number }[] = [];
      const insert = db.prepare('INSERT INTO UmbraMessage (id, bot_id, role, content, createdAt, images, thread_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const m of messages) {
        const role = m.role === 'assistant' ? 'assistant' : 'user';
        const { lastInsertRowid } = insert.run(m.id, botId, role, m.content, m.createdAt, m.images, threadId);
        landed.push({ from: m.rid, to: Number(lastInsertRowid) });
      }
      result.messages += messages.length;
      /** "Read up to old row N" becomes "read up to the copy of the last message at or before N". */
      const moved = (oldRow: number | null | undefined): number => {
        let to = 0;
        for (const row of landed) {
          if (row.from > Number(oldRow ?? 0)) break;
          to = row.to;
        }
        return to;
      };

      const from = keys.lumen(conv.id);
      const to = keys.thread(botId, threadId);

      // The running summary of the chat's older part.
      const memory = db.prepare('SELECT summary, summary_upto, episodes_upto, updatedAt FROM ChatMemory WHERE chat = ?').get(from) as
        | { summary: string; summary_upto: number; episodes_upto: number; updatedAt: string }
        | undefined;
      if (memory) {
        db.prepare(
          `INSERT INTO ChatMemory (chat, summary, summary_upto, episodes_upto, updatedAt) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(chat) DO UPDATE SET summary = excluded.summary, summary_upto = excluded.summary_upto,
             episodes_upto = excluded.episodes_upto, updatedAt = excluded.updatedAt`,
        ).run(to, memory.summary, moved(memory.summary_upto), moved(memory.episodes_upto), memory.updatedAt);
      }

      // The saved exchanges, looked up when the talk comes back to something old.
      const episodes = db
        .prepare('SELECT user_id, last_row_id, text, embedding, embedding_model, createdAt FROM ChatEpisode WHERE chat = ? ORDER BY id')
        .all(from) as { user_id: string; last_row_id: number; text: string; embedding: unknown; embedding_model: string; createdAt: string }[];
      const addEpisode = db.prepare(
        'INSERT INTO ChatEpisode (user_id, chat, last_row_id, text, embedding, embedding_model, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of episodes) addEpisode.run(e.user_id, to, moved(e.last_row_id), e.text, e.embedding, e.embedding_model, e.createdAt);

      // How far the chat has been read for facts about the person. Lumen keeps this under the
      // conversation's own id. Without it the Flicker would read the whole chat for facts again.
      const cursor = db.prepare('SELECT last_row_id FROM memory_extractions WHERE conversation_id = ?').get(conv.id) as { last_row_id: number } | undefined;
      if (cursor) {
        db.prepare(
          `INSERT INTO memory_extractions (conversation_id, last_row_id) VALUES (?, ?)
           ON CONFLICT(conversation_id) DO UPDATE SET last_row_id = excluded.last_row_id`,
        ).run(to, moved(cursor.last_row_id));
      }

      db.prepare('INSERT INTO UmbraLumenImport (conversation_id, bot_id, thread_id, importedAt) VALUES (?, ?, ?, ?)').run(conv.id, botId, threadId, now);
      result.threads++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return result;
}

/**
 * The artifacts (documents, pages, images...) made in conversations that were copied to this
 * Flicker move to its Artifacts list, since the Lumen page that listed them is gone. Unlike the
 * conversations these are moved, not copied: an artifact has no second home to keep a backup in.
 * Safe to run again. Returns how many moved.
 */
export function moveLumenArtifacts(db: SqlDb, userId: string, botId: string, botName: string): number {
  const where = `user_id = ? AND app = 'lumen' AND source_kind = 'chat'
    AND source_id IN (SELECT conversation_id FROM UmbraLumenImport WHERE bot_id = ?)`;
  const found = db.prepare(`SELECT COUNT(*) AS n FROM Artifact WHERE ${where}`).get(userId, botId) as { n: number };
  if (!found.n) return 0;
  db.prepare(`UPDATE Artifact SET app = 'umbra', source_kind = 'bot', source_id = ?, source_name = ? WHERE ${where}`).run(botId, botName, userId, botId);
  return found.n;
}
