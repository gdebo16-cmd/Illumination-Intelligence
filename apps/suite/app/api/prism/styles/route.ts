// GET /api/prism/styles — the Art style list: the built-in styles, plus a style for every LoRA you
// trained in the LoRA Maker (they come from <lora-datasets>\registry.json, see features/prism/server/lora/registry.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { PRISM_STYLES } from '@/features/prism/config/styles';
import { customStyles } from '@/features/prism/server/lora/registry';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json([...PRISM_STYLES, ...customStyles()], { headers: { 'Cache-Control': 'no-store' } });
}