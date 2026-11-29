// GET /api/eclipse/figures/<id>/source — the picture a figure was made from.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { readFigureFile } from '@/features/eclipse/server/figures';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const file = readFigureFile(userId, id, 'source');
  if (!file) return NextResponse.json({ error: 'Picture not found.' }, { status: 404 });
  return new NextResponse(new Uint8Array(file), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}
