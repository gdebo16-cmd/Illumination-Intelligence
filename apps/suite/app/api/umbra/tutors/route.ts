// GET  /api/umbra/tutors — your Code tutor projects
// POST /api/umbra/tutors — start one: { name, codeFolder, notesFile?, model?, think?, personality? }
// Each project is a tutor bot with its own chat, at /umbra/<id> (features/umbra/server/tutor.ts).

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { createTutor, listTutors } from '@/features/umbra/server/bots';
import { validateTutor } from '@/features/umbra/server/tutor';

export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listTutors(userId));
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const checked = validateTutor(await req.json().catch(() => ({})));
  if ('error' in checked) return NextResponse.json(checked, { status: 400 });
  return NextResponse.json(createTutor(userId, checked.tutor), { status: 201 });
}
