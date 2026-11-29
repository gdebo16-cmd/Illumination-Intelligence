import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { assetFiles } from '@/core/assets/assets';

// GET /api/assets/<asset id>/file
//   The asset's original file (a .png, an .mp4, a .glb…), whichever creator made it. The creator
//   hands it over through its plugin (core/creators/plugin.ts), so this address never needs to know
//   where Prism or Eclipse keeps its files. Only the signed-in profile's own assets are served.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();

  const { id } = await params;
  const file = assetFiles(userId, id)?.original();
  if (!file) return NextResponse.json({ error: 'That file wasn’t found.' }, { status: 404 });
  return new Response(new Uint8Array(file.data), {
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': `inline; filename="${file.fileName.replace(/[^\w .-]+/g, '_')}"`,
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
