// GET  /api/suite/rebuild — how the last rebuild started from the app went, and which build is live
// POST /api/suite/rebuild — start one (the same as typing `suite rebuild`; see core/suite/rebuild.ts)

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { rebuildStatus, startRebuild } from '@/core/suite/rebuild';

export async function GET() {
  await connection();
  if (!(await getCurrentUserId())) return noProfile();
  return NextResponse.json(rebuildStatus());
}

export async function POST() {
  if (!(await getCurrentUserId())) return noProfile();
  try {
    return NextResponse.json(startRebuild(), { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 409 });
  }
}
