// GET    /api/umbra/bots/<id>/messages — the bot's chat history, oldest first, then your messages
//        still waiting their turn (queued: true; features/umbra/server/runs.ts)
// DELETE /api/umbra/bots/<id>/messages — clear the chat (the bot itself stays)
// Add ?thread=<thread id> to read or clear one of its threads instead of its main chat
// (features/umbra/server/threads.ts).

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { clearMessages, getBot, listMessages } from '@/features/umbra/server/bots';
import { workHeaders } from '@/features/umbra/server/busy';
import { activeRun, chatBusy, queuedFor } from '@/features/umbra/server/runs';
import { getThread } from '@/features/umbra/server/threads';

type Params = { params: Promise<{ id: string }> };

/** The Flicker, and which of its chats is meant: `threadId` is null for its main chat. */
async function ownedBot(req: Request, params: Params['params']) {
  const userId = await getCurrentUserId();
  if (!userId) return { error: noProfile() };
  const bot = getBot(userId, (await params).id);
  if (!bot) return { error: NextResponse.json({ error: 'Flicker not found.' }, { status: 404 }) };
  const threadId = new URL(req.url).searchParams.get('thread') || null;
  if (threadId && !getThread(userId, bot.id, threadId)) {
    return { error: NextResponse.json({ error: 'Conversation not found.' }, { status: 404 }) };
  }
  return { bot, threadId };
}

export async function GET(req: Request, { params }: Params) {
  const found = await ownedBot(req, params);
  if ('error' in found) return found.error;
  const headers = workHeaders(`bot:${found.bot.id}`);
  // A background run (features/umbra/server/runs.ts) also counts, e.g. a job another Flicker handed this one.
  if (chatBusy(found.bot.id)) headers['X-Umbra-Busy'] = '1';
  const queued = queuedFor(found.bot.id, found.threadId).map((q) => ({
    id: `queued-${q.id}`, role: 'user' as const, content: q.message, createdAt: q.createdAt, queued: true,
    ...(q.images.length ? { images: q.images } : {}),
  }));
  // The Flicker works on one thing at a time. If that is in another of its conversations and
  // nothing is waiting in this one, this conversation isn't the busy one.
  const run = activeRun(found.bot.id);
  if (run && run.threadId !== found.threadId && queued.length === 0) headers['X-Umbra-Busy'] = '0';
  return NextResponse.json([...listMessages(found.bot.id, 200, found.threadId), ...queued], { headers });
}

export async function DELETE(req: Request, { params }: Params) {
  const found = await ownedBot(req, params);
  if ('error' in found) return found.error;
  if (activeRun(found.bot.id)) {
    return NextResponse.json({ error: `${found.bot.name} is still working. Clear the chat after it finishes.` }, { status: 409 });
  }
  clearMessages(found.bot.id, found.threadId);
  return NextResponse.json({ cleared: true });
}
