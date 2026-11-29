// GET  /api/umbra/bots/<id>/threads — this Flicker's threads, the one used most recently first
// POST /api/umbra/bots/<id>/threads — start a new thread: { title? }
//
// A thread is a separate conversation with the same Flicker (features/umbra/server/threads.ts). Its messages
// are read and sent through the usual chat addresses with the thread's id:
//   GET  /api/umbra/bots/<id>/messages?thread=<thread id>
//   POST /api/umbra/bots/<id>/chat      with "thread": "<thread id>"

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getBot } from '@/features/umbra/server/bots';
import { createThread, listThreads } from '@/features/umbra/server/threads';

type Params = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Flicker not found.' }, { status: 404 });

export async function GET(_req: Request, { params }: Params) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const bot = getBot(userId, (await params).id);
  if (!bot) return notFound();
  return NextResponse.json(listThreads(userId, bot.id));
}

export async function POST(req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { title?: unknown };
  const thread = createThread(userId, (await params).id, body.title);
  return thread ? NextResponse.json(thread, { status: 201 }) : notFound();
}
