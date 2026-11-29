// PUT /api/lora/projects/<id>/captions — save one picture's caption: { name, caption }.
// (The captions are the .txt files next to the pictures, which is what AI Toolkit trains from.)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getProject, saveCaption } from '@/features/prism/server/lora/projects';
import { readJobFile } from '@/features/prism/server/lora/running';

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  if (!getProject(id)) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
  if (readJobFile(id)?.status === 'running') {
    return NextResponse.json({ error: 'A job is running for this project. Wait for it to finish.' }, { status: 409 });
  }
  try {
    const body = (await req.json()) as { name?: unknown; caption?: unknown };
    if (typeof body.caption !== 'string') throw new Error('Send { name, caption }.');
    saveCaption(id, String(body.name), body.caption);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}