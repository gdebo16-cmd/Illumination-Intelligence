// GET  /api/aria/board — your soundboard: its buttons, in order
// POST /api/aria/board — put a sound on it: { soundId, label?, color? }
// PUT  /api/aria/board — a new order for the buttons: { ids: [first, …, last] }
// Each answers with the whole board (features/aria/server/soundboard.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { addButton, listBoard, orderBoard } from '@/features/aria/server/soundboard';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listBoard(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { soundId?: unknown; label?: unknown; color?: unknown };
  try {
    return NextResponse.json(addButton(userId, body.soundId, body), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function PUT(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
  try {
    return NextResponse.json(orderBoard(userId, body.ids));
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
