// GET  /api/aria/sounds — your sounds, newest first
// POST /api/aria/sounds — start making one: { prompt, kind, seconds, expand }. Answers right away; the sound is made in the background.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listSounds, startSound } from '@/features/aria/server/sounds';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listSounds(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { prompt?: unknown; kind?: unknown; seconds?: unknown; expand?: unknown };
  try {
    return NextResponse.json(startSound(userId, body), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
