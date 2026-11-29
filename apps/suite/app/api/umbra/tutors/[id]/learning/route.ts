// GET    /api/umbra/tutors/<id>/learning — a Code tutor project's learning log, newest first
// DELETE /api/umbra/tutors/<id>/learning — forget one entry: { entryId }

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getBot } from '@/features/umbra/server/bots';
import { forgetLearning, listLearning } from '@/features/umbra/server/tutor';

type Params = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Project not found.' }, { status: 404 });

/** The project, only if it's a Code tutor project of this profile. */
async function project(params: Params['params']) {
  const userId = await getCurrentUserId();
  if (!userId) return { error: noProfile() };
  const bot = getBot(userId, (await params).id);
  return bot?.kind === 'tutor' ? { bot } : { error: notFound() };
}

export async function GET(_req: Request, { params }: Params) {
  const found = await project(params);
  if ('error' in found) return found.error;
  return NextResponse.json(listLearning(found.bot.id));
}

export async function DELETE(req: Request, { params }: Params) {
  const found = await project(params);
  if ('error' in found) return found.error;
  const { entryId } = await req.json().catch(() => ({}));
  if (typeof entryId !== 'string' || !forgetLearning(found.bot.id, entryId)) {
    return NextResponse.json({ error: 'That entry isn’t in the log.' }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
