// GET  /api/umbra/bots — your bots, most recently used first
// POST /api/umbra/bots — create a bot: { name, flame, personality, purpose, model }

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { createBot, listBots, validateBot } from '@/features/umbra/server/bots';
import { isBotMode } from '@/features/umbra/config/umbra';

export async function GET(req: Request) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  // ?mode=coder lists the Coder side; anything else is the Helper side.
  const mode = new URL(req.url).searchParams.get('mode');
  return NextResponse.json(listBots(userId, isBotMode(mode) ? mode : 'helper'));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const checked = validateBot(await req.json().catch(() => ({})));
  if ('error' in checked) return NextResponse.json(checked, { status: 400 });
  return NextResponse.json(createBot(userId, checked.bot), { status: 201 });
}
