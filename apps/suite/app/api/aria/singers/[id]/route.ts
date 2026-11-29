// GET /api/aria/singers/<id> — a ready-made singer's sample clip (.mp3), to listen to before picking one.
// The singers are listed in features/aria/config.ts (SINGERS); the clips are the same for every profile.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { findSinger } from '@/features/aria/config';
import { readSinger } from '@/features/aria/server/sounds';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const singer = findSinger((await params).id);
  const clip = singer && readSinger(singer.id);
  if (!clip) return NextResponse.json({ error: 'That singer wasn’t found.' }, { status: 404 });
  return new Response(new Uint8Array(clip), { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(clip.length), 'Cache-Control': 'private, max-age=86400' } });
}
