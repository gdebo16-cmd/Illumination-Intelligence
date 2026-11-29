// GET    /api/aria/sounds/<id> — the finished sound (.mp3); with ?video=1, the video it was made for with the sound on it (.mp4)
// DELETE /api/aria/sounds/<id> — delete it
//
// The .mp3 is sent whole, or in the piece that was asked for. Safari on an iPhone asks for a sound a
// piece at a time ("Range: bytes=0-1" first) and will not play it unless it is answered that way,
// the same as Prism's videos (app/api/prism/videos/[id]/route.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteSound, readSound } from '@/features/aria/server/sounds';

const CACHE = 'private, max-age=3600';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const asVideo = new URL(req.url).searchParams.get('video') === '1';
  const type = asVideo ? 'video/mp4' : 'audio/mpeg';
  const mp3 = readSound(userId, (await params).id, asVideo);
  if (!mp3) return NextResponse.json({ error: 'That sound wasn’t found.' }, { status: 404 });

  const size = mp3.length;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '');
  // No piece asked for: send the whole file.
  if (!range || (!range[1] && !range[2])) {
    return new Response(new Uint8Array(mp3), {
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes', 'Cache-Control': CACHE },
    });
  }
  // "bytes=100-199" = those bytes; "bytes=100-" = from 100 to the end; "bytes=-500" = the last 500.
  let start = range[1] ? Number(range[1]) : size - Number(range[2]);
  let end = range[1] && range[2] ? Number(range[2]) : size - 1;
  start = Math.max(0, start);
  end = Math.min(end, size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(new Uint8Array(mp3.subarray(start, end + 1)), {
    status: 206,
    headers: {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': CACHE,
    },
  });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const result = deleteSound(userId, (await params).id);
  if (result === 'missing') return NextResponse.json({ error: 'That sound wasn’t found.' }, { status: 404 });
  if (result === 'working') return NextResponse.json({ error: 'That sound is still being made.' }, { status: 409 });
  return NextResponse.json({ ok: true });
}
