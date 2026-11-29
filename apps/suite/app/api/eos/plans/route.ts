// GET  /api/eos/plans — your plans, the one changed last first
// POST /api/eos/plans — start a new one: { name? }. Answers with the whole plan.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { createPlan, listPlans } from '@/features/eos/server/plans';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listPlans(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { name?: unknown };
  return NextResponse.json(createPlan(userId, body.name), { status: 201 });
}
