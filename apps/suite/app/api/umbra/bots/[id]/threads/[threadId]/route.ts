// PATCH  /api/umbra/bots/<id>/threads/<thread id> — rename it: { title }
// DELETE /api/umbra/bots/<id>/threads/<thread id> — delete it and its messages (the Flicker stays)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { activeRun } from '@/features/umbra/server/runs';
import { deleteThread, getThread, renameThread } from '@/features/umbra/server/threads';

type Params = { params: Promise<{ id: string; threadId: string }> };
const notFound = () => NextResponse.json({ error: 'Conversation not found.' }, { status: 404 });

export async function PATCH(req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id, threadId } = await params;
  if (!getThread(userId, id, threadId)) return notFound();
  const body = (await req.json().catch(() => ({}))) as { title?: unknown };
  const thread = renameThread(userId, id, threadId, body.title);
  return thread ? NextResponse.json(thread) : NextResponse.json({ error: 'Give the conversation a title.' }, { status: 400 });
}

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id, threadId } = await params;
  if (!getThread(userId, id, threadId)) return notFound();
  if (activeRun(id)?.threadId === threadId) {
    return NextResponse.json({ error: 'The Flicker is still working in this conversation. Delete it after it finishes.' }, { status: 409 });
  }
  deleteThread(userId, id, threadId);
  return NextResponse.json({ deleted: true });
}
