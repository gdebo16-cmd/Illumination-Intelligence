// POST /api/umbra/bots/<id>/run/stop — stop what the Flicker is working on right now.
// Its reply ends with "Stopped." and the steps it had finished (features/umbra/server/runs.ts, stopRun).

import { NextResponse } from 'next/server';
import { getCurrentUserId } from '@/core/db/user';
import { getBot } from '@/features/umbra/server/bots';
import { stopRun } from '@/features/umbra/server/runs';

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return NextResponse.json({ error: 'Please select a user profile first.' }, { status: 401 });
  const bot = getBot(userId, (await params).id);
  if (!bot) return NextResponse.json({ error: 'Flicker not found.' }, { status: 404 });
  const result = stopRun(bot.id);
  if (result === 'elsewhere') {
    return NextResponse.json({ error: `${bot.name} is working in the other copy of the app, so it can’t be stopped from here.` }, { status: 409 });
  }
  return NextResponse.json({ stopped: result === 'stopped' });
}
