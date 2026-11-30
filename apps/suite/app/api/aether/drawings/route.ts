// GET  /api/aether/drawings — your drawings, the one changed last first
// POST /api/aether/drawings — start a new one: { name? }. Answers with the whole drawing.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { createDrawing, listDrawings } from '@/features/aether/server/drawings';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listDrawings(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  return NextResponse.json(createDrawing(userId, body.name), { status: 201 });
}
