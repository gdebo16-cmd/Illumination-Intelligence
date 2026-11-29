// POST /api/umbra/primary/import — copy your Lumen conversations into threads of your primary
// Flicker. Answers { threads, messages, empty, artifacts }: how many were copied this time. Running it again
// copies only conversations that are new since. See features/umbra/server/lumen-import.ts.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { importLumenToPrimary } from '@/features/umbra/server/primary';

export async function POST() {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const result = importLumenToPrimary(userId);
  if ('error' in result) return NextResponse.json(result, { status: 400 });
  return NextResponse.json(result);
}
