// GET  /api/aria/sounds[?asset=<id>] — your sounds, newest first (and that one too, however old it is)
// POST /api/aria/sounds — start making one: { prompt, kind, seconds, expand } and, for a song, { lyrics, speed, mood }; for a video, { video: <asset id> }; a song sung in a chosen voice, { voice: 'saved' }, { voice: 'fresh', voiceData: <.wav as base64> } or { voice: 'singer', singer: <id> }; music made with the song model, { maker: 'song' }; the full sound model, { quality: 'best' }. Answers right away; the sound is made in the background.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getSound, listSounds, startSound } from '@/features/aria/server/sounds';

export async function GET(req: Request) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const sounds = listSounds(userId);
  // Opened on a chosen sound from the Library: make sure it is in the list, even if it is an old one.
  const asked = new URL(req.url).searchParams.get('asset');
  const extra = asked && !sounds.some((s) => s.id === asked) ? getSound(userId, asked) : null;
  return NextResponse.json(extra ? [...sounds, extra] : sounds);
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { prompt?: unknown; kind?: unknown; seconds?: unknown; expand?: unknown; lyrics?: unknown; speed?: unknown; mood?: unknown; video?: unknown; voice?: unknown; voiceData?: unknown; singer?: unknown; maker?: unknown; quality?: unknown };
  try {
    return NextResponse.json(startSound(userId, body), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
