// GET /api/prism/images — the signed-in profile's pictures, newest first.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listImages } from '@/features/prism/server/images';

export async function GET() {
  // Run on every request, never a saved copy from build time.
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listImages(userId));
}
