// GET    /api/queue        — where your own live request is in the line for the graphics card (<QueueNotice> asks this)
// GET    /api/queue?all=1  — the whole line: what is running on each computer and what waits
// DELETE /api/queue        — clear the line: stop what is being made (not chat replies) and take out what waits
// DELETE /api/queue?id=j12 — stop or take out that one job

import { NextResponse } from 'next/server';
import { gpuQueue } from '@/core/queue/queue';
import { getCurrentUserId, noProfile } from '@/core/db/user';

export async function GET(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return NextResponse.json({ waiting: false, place: 0, ahead: 0 });
  if (new URL(req.url).searchParams.get('all') === '1') {
    // Whose job each is stays on the server; the page only learns which are yours.
    return NextResponse.json(gpuQueue.listJobs().map(({ userId: owner, ...job }) => ({ ...job, mine: owner === userId })));
  }
  return NextResponse.json(gpuQueue.statusFor(userId));
}

export async function DELETE(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const id = new URL(req.url).searchParams.get('id');
  if (id) return NextResponse.json({ result: await gpuQueue.cancelJob(id) });
  return NextResponse.json(await gpuQueue.clear());
}
