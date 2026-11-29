// GET    /api/eos/plans/<id> — one plan with everything in it
// PUT    /api/eos/plans/<id> — store a change: { name?, data? } (data is the whole plan)
// DELETE /api/eos/plans/<id> — delete it

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deletePlan, getPlan, savePlan } from '@/features/eos/server/plans';

type Params = { params: Promise<{ id: string }> };
const missing = () => NextResponse.json({ error: 'That plan wasn’t found.' }, { status: 404 });

export async function GET(_req: Request, { params }: Params) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const plan = getPlan(userId, (await params).id);
  return plan ? NextResponse.json(plan) : missing();
}

export async function PUT(req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; data?: unknown };
  try {
    const saved = savePlan(userId, (await params).id, body);
    return saved ? NextResponse.json(saved) : missing();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return deletePlan(userId, (await params).id) ? NextResponse.json({ ok: true }) : missing();
}
