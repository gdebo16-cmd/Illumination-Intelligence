// GET /api/prism/styles — the Art style list: the built-in styles, plus a style for every LoRA you
// trained in the LoRA Maker (they come from <lora-datasets>\registry.json, see lib/lora/registry.ts).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/lib/user';
import { PRISM_STYLES } from '@/config/prism-styles';
import { customStyles } from '@/lib/lora/registry';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json([...PRISM_STYLES, ...customStyles()], { headers: { 'Cache-Control': 'no-store' } });
}