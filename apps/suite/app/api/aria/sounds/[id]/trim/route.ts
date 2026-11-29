// POST /api/aria/sounds/<id>/trim — keep only a stretch of a finished sound, as a new sound.
// Body: { start?: seconds, end?: seconds }. Leave one out to keep from the beginning or to the end.
// The original is kept. Answers with the new sound (features/aria/server/sounds.ts, trimSound).

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { trimSound } from '@/features/aria/server/sounds';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { start?: unknown; end?: unknown };
  try {
    return NextResponse.json({ sound: trimSound(userId, (await params).id, body.start, body.end) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || 'The sound could not be trimmed.' }, { status: 400 });
  }
}
