// GET    /api/aria/voice          — { saved, savedAt }: does this profile have a saved voice?
// GET    /api/aria/voice?file=1   — the saved recording itself (.wav), to listen to
// PUT    /api/aria/voice          — save a recording as this profile's voice (the body is the .wav)
// DELETE /api/aria/voice          — forget the saved voice
//
// The voice is used for the singing in a song (features/aria/server/voices.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteVoice, readVoice, saveVoice, voiceInfo } from '@/features/aria/server/voices';

export async function GET(req: Request) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  if (new URL(req.url).searchParams.get('file') !== '1') return NextResponse.json(voiceInfo(userId));
  const wav = readVoice(userId);
  if (!wav) return NextResponse.json({ error: 'You have no saved voice yet.' }, { status: 404 });
  return new Response(new Uint8Array(wav), { headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(wav.length), 'Cache-Control': 'private, no-store' } });
}

export async function PUT(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  try {
    saveVoice(userId, Buffer.from(await req.arrayBuffer()));
    return NextResponse.json(voiceInfo(userId));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE() {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  deleteVoice(userId);
  return NextResponse.json(voiceInfo(userId));
}
