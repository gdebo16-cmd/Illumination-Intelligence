// GET /api/eclipse/figures/<id>/look — a quick picture of a finished figure from four sides.
// Drawn in the app from the .glb (features/eclipse/server/quick-look.ts), with no Blender; the
// first look at a figure takes about a second, after that the kept picture is sent.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { figureLook } from '@/features/eclipse/server/figures';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  try {
    const look = await figureLook(userId, id);
    if (!look) return NextResponse.json({ error: 'That figure wasn’t found, or it isn’t finished yet.' }, { status: 404 });
    // A finished figure never changes, so its picture can be kept by the browser.
    return new NextResponse(new Uint8Array(look.png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=31536000, immutable' } });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message || 'The figure could not be drawn.' }, { status: 422 });
  }
}
