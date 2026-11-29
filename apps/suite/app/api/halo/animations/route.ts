// GET  /api/halo/animations — your saved animations, newest first
// POST /api/halo/animations — save one: { name, animation (the Lottie file), settings (how it was made) }

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listAnimations, saveAnimation } from '@/features/halo/server/animations';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listAnimations(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; animation?: unknown; settings?: unknown };
  try {
    return NextResponse.json(saveAnimation(userId, body.name, body.animation, body.settings), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
