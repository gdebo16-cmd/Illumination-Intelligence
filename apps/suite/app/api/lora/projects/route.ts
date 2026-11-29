// GET /api/lora/projects  — the LoRA Maker's projects, the base models you can pick, and whether the
//                           graphics card is free right now.
// POST /api/lora/projects — start a project: { name, trigger, base }. Make it, then add pictures
//                           (POST /api/lora/projects/<id>/images).
//
// The whole LoRA Maker (this folder) needs a selected profile, like every other suite API.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { LORA_BASES } from '@/features/prism/config/lora-bases';
import { createProject, listProjects } from '@/features/prism/server/lora/projects';
import { gpuStatus } from '@/features/prism/server/lora/jobs';
import { readRegistry } from '@/features/prism/server/lora/registry';

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(
    { projects: listProjects(), bases: LORA_BASES, gpu: await gpuStatus(), registered: readRegistry() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Send JSON: { name, trigger, base }.' }, { status: 400 });
  }
  try {
    return NextResponse.json(createProject({ name: body.name, trigger: body.trigger, base: body.base }), { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}