// GET /api/prism/jobs — the signed-in profile's pictures still being made, and the ones that
// finished or failed in the last hour, newest first. The Prism page checks this every couple of
// seconds while a picture is being made, and whenever you come back to the app.
// (POST /api/prism/generate and /api/prism/upscale start the jobs; see features/prism/server/imageJobs.ts.)

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listImageJobs } from '@/features/prism/server/imageJobs';

export async function GET() {
  // Run on every request, never a saved copy from build time.
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listImageJobs(userId), { headers: { 'Cache-Control': 'no-store' } });
}
