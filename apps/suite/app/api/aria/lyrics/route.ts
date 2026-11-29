// POST /api/aria/lyrics — write the words of a song: { theme, style, seconds } → { lyrics }.
// A local language model writes them (features/aria/server/lyrics.ts); it waits its turn for the graphics card.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { writeLyrics } from '@/features/aria/server/lyrics';

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { theme?: unknown; style?: unknown; seconds?: unknown };
  try {
    return NextResponse.json({ lyrics: await writeLyrics(userId, body) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
