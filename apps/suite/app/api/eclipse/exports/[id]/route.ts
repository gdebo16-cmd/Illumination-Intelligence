// GET /api/eclipse/exports/<id> — download an exported file (STL, USDZ, FBX or OBJ zip).
// Add ?view=1 to open it in place instead (used for AR on iPhone with the USDZ).

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { readExport } from '@/features/eclipse/server/exports';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const found = readExport(userId, id);
  if (!found) return NextResponse.json({ error: 'File not found.' }, { status: 404 });
  const view = new URL(req.url).searchParams.get('view') === '1';
  return new NextResponse(new Uint8Array(found.file), {
    headers: {
      'Content-Type': found.mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
      ...(view ? {} : { 'Content-Disposition': `attachment; filename="${found.fileName}"` }),
    },
  });
}
