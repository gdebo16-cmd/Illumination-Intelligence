// GET    /api/halo/animations/<id> — the saved animation's Lottie file
// DELETE /api/halo/animations/<id> — delete it

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteAnimation, readAnimation } from '@/features/halo/server/animations';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const lottie = readAnimation(userId, (await params).id);
  if (lottie === null) return NextResponse.json({ error: 'That animation wasn’t found.' }, { status: 404 });
  return new Response(lottie, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=3600' } });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  if (!deleteAnimation(userId, (await params).id)) return NextResponse.json({ error: 'That animation wasn’t found.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
