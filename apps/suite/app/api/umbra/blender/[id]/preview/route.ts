// GET /api/umbra/blender/<id>/preview — the preview PNG from a blender_run job.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { readBlenderJobFile } from '@/features/eclipse/server/flicker-tools';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const file = readBlenderJobFile(userId, id, 'preview');
  if (!file) return NextResponse.json({ error: 'Preview not found.' }, { status: 404 });
  return new NextResponse(new Uint8Array(file), {
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}
