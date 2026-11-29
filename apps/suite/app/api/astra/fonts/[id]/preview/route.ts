// GET /api/astra/fonts/<id>/preview?text=… — a picture (SVG) of that text set in the font.
// Without text it shows a sentence that uses every letter. (features/astra/server/preview.ts)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getFont } from '@/features/astra/server/fonts';
import { DEFAULT_PREVIEW_TEXT, fontPreviewSvg } from '@/features/astra/server/preview';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const font = getFont(userId, (await params).id);
  if (!font) return NextResponse.json({ error: 'Font not found.' }, { status: 404 });
  const text = new URL(req.url).searchParams.get('text') || DEFAULT_PREVIEW_TEXT;
  return new Response(fontPreviewSvg(font, text).svg, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}
