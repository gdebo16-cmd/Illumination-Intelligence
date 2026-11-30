// GET /api/aether/drawings/<id>/svg — the drawing as an .svg picture, written from its data
// (toSvg in features/aether/config.ts). Used as its preview in the Library; ?download=1 saves it.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { toSvg } from '@/features/aether/config';
import { getDrawing } from '@/features/aether/server/drawings';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const drawing = getDrawing(userId, (await params).id);
  if (!drawing) return NextResponse.json({ error: 'That drawing wasn’t found.' }, { status: 404 });
  const name = drawing.name.replace(/[^\w .-]+/g, '_').trim() || 'drawing';
  return new Response(toSvg(drawing.data), {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
      // An .svg opened on its own is a page: this one may hold shapes and nothing else.
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      ...(new URL(req.url).searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${name}.svg"` } : {}),
    },
  });
}
