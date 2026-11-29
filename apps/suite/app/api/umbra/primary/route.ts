// GET /api/umbra/primary — your primary Flicker: { botId } (null when none is picked)
// PUT /api/umbra/primary — pick it: { botId }, or { botId: null } for none. Picking one also brings
// the profile's older Lumen chats into it (features/umbra/server/lumen-import.ts): { botId, imported }.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { clearPrimaryFlicker, getPrimaryFlicker, importLumenToPrimary, setPrimaryFlicker } from '@/features/umbra/server/primary';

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
  let imported: unknown = null;
  try {
    imported = importLumenToPrimary(userId);
  } catch (err) {
    console.error('Bringing Lumen chats to the primary Flicker failed:', err);
  }
  return NextResponse.json({ botId: chosen.id, imported });
}
