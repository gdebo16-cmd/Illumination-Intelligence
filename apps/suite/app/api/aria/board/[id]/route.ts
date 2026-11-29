// PATCH  /api/aria/board/<id> — change a soundboard button: { label?, color?, loop?, volume? }
// DELETE /api/aria/board/<id> — take it off the board (the sound itself stays in Aria)
// Each answers with the whole board.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { changeButton, removeButton } from '@/features/aria/server/soundboard';

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { label?: unknown; color?: unknown; loop?: unknown; volume?: unknown };
  try {
    return NextResponse.json(changeButton(userId, (await params).id, body));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 404 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(removeButton(userId, (await params).id));
}
