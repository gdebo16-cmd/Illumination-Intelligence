// GET /api/lora/projects/<id> — one project: pictures with captions, the job (with step and loss while
// it runs), the graphics-card lock, which model files are already here, and the training settings
// file. The page asks for this every few seconds while a job runs; asking is also what wraps up a
// job that has ended (see features/prism/server/lora/jobs.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { projectState } from '@/features/prism/server/lora/state';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const state = await projectState(id);
  if (!state) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
  return NextResponse.json(state, { headers: { 'Cache-Control': 'no-store' } });
}