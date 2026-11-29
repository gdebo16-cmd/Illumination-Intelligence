// DELETE /api/eclipse/figures/<id> — delete a figure and its files for good.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { deleteFigure } from '@/features/eclipse/server/figures';
import { deleteExportsFor } from '@/features/eclipse/server/exports';

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const result = deleteFigure(userId, id);
  if (result === 'missing') return NextResponse.json({ error: 'Figure not found.' }, { status: 404 });
  if (result === 'working') return NextResponse.json({ error: 'This figure is still being made. Delete it once it’s done.' }, { status: 409 });
  deleteExportsFor(userId, id);
  return NextResponse.json({ ok: true });
}
