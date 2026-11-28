// GET /api/umbra/primary — your primary Flicker: { botId } (null when none is picked)
// PUT /api/umbra/primary — pick it: { botId }, or { botId: null } for none

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/lib/user';
import { clearPrimaryFlicker, getPrimaryFlicker, setPrimaryFlicker } from '@/lib/umbra/primary';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json({ botId: getPrimaryFlicker(userId)?.id ?? null });
}

export async function PUT(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { botId?: unknown };
  if (body.botId === null || body.botId === '') {
    clearPrimaryFlicker(userId);
    return NextResponse.json({ botId: null });
  }
  if (typeof body.botId !== 'string') return NextResponse.json({ error: 'Pick a Flicker.' }, { status: 400 });
  const chosen = setPrimaryFlicker(userId, body.botId);
  if ('error' in chosen) return NextResponse.json(chosen, { status: 400 });
  return NextResponse.json({ botId: chosen.id });
}
