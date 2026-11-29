// GET    /api/aria/sounds/<id> — the finished sound (.mp3)
// DELETE /api/aria/sounds/<id> — delete it

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteSound, readSound } from '@/features/aria/server/sounds';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const mp3 = readSound(userId, (await params).id);
  if (!mp3) return NextResponse.json({ error: 'That sound wasn’t found.' }, { status: 404 });
  return new Response(new Uint8Array(mp3), {
    headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(mp3.length), 'Accept-Ranges': 'none', 'Cache-Control': 'private, max-age=3600' },
  });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const result = deleteSound(userId, (await params).id);
  if (result === 'missing') return NextResponse.json({ error: 'That sound wasn’t found.' }, { status: 404 });
  if (result === 'working') return NextResponse.json({ error: 'That sound is still being made.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
