// POST /api/prism/videos/<id>/smooth — "Smooth" a finished video: make a copy with an
// in-between frame after every frame (RIFE, features/prism/server/smooth.ts). Answers straight away with
// the new video, status 'working'; check GET /api/prism/videos until it says 'done'.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { startSmooth } from '@/features/prism/server/videos';

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const result = startSmooth(userId, id);
  if (result === 'missing') return NextResponse.json({ error: 'Video not found.' }, { status: 404 });
  if (result === 'not-done') return NextResponse.json({ error: 'Wait for the video to finish first.' }, { status: 409 });
  if (result === 'smoothed') return NextResponse.json({ error: 'This video is already smooth.' }, { status: 409 });
  return NextResponse.json(result, { status: 202 });
}
