// PUT    /api/umbra/tutors/<id> — change a Code tutor project (same fields as creating one)
// DELETE /api/umbra/tutors/<id> — remove the project and its chat (the project's files are untouched)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteBot, getBot, updateTutor } from '@/features/umbra/server/bots';
import { validateTutor } from '@/features/umbra/server/tutor';

type Params = { params: Promise<{ id: string }> };
const notFound = () => NextResponse.json({ error: 'Project not found.' }, { status: 404 });

export async function PUT(req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const checked = validateTutor(await req.json().catch(() => ({})));
  if ('error' in checked) return NextResponse.json(checked, { status: 400 });
  const tutor = updateTutor(userId, (await params).id, checked.tutor);
  return tutor ? NextResponse.json(tutor) : notFound();
}

export async function DELETE(_req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const id = (await params).id;
  if (getBot(userId, id)?.kind !== 'tutor') return notFound();
  return deleteBot(userId, id) ? NextResponse.json({ deleted: true }) : notFound();
}
