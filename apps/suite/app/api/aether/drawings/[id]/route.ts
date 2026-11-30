// GET    /api/aether/drawings/<id> — one drawing with everything in it
// PUT    /api/aether/drawings/<id> — store a change: { name?, data? } (data is the whole drawing)
// DELETE /api/aether/drawings/<id> — delete it

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteDrawing, getDrawing, saveDrawing } from '@/features/aether/server/drawings';

type Params = { params: Promise<{ id: string }> };
const missing = () => NextResponse.json({ error: 'That drawing wasn’t found.' }, { status: 404 });

export async function GET(_req: Request, { params }: Params) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const drawing = getDrawing(userId, (await params).id);
  return drawing ? NextResponse.json(drawing) : missing();
}

export async function PUT(req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; data?: unknown };
  try {
    const saved = saveDrawing(userId, (await params).id, body);
    return saved ? NextResponse.json(saved) : missing();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return deleteDrawing(userId, (await params).id) ? NextResponse.json({ ok: true }) : missing();
}
