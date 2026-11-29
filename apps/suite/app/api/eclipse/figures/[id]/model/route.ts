// GET /api/eclipse/figures/<id>/model — the finished .glb, only for the profile that made it.
// Add ?download=1 to save it as a file instead of showing it.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getFigure, readFigureFile } from '@/features/eclipse/server/figures';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const figure = getFigure(userId, id);
  const file = figure && readFigureFile(userId, id, 'model');
  if (!figure || !file) return NextResponse.json({ error: 'Figure not found.' }, { status: 404 });

  const download = new URL(req.url).searchParams.get('download') === '1';
  const fileName = `${figure.name.replace(/[^\w -]+/g, '').trim().slice(0, 60) || 'figure'}.glb`;
  return new NextResponse(new Uint8Array(file), {
    headers: {
      'Content-Type': 'model/gltf-binary',
      // A figure never changes once made, so the browser can keep it.
      'Cache-Control': 'private, max-age=31536000, immutable',
      ...(download ? { 'Content-Disposition': `attachment; filename="${fileName}"` } : {}),
    },
  });
}
