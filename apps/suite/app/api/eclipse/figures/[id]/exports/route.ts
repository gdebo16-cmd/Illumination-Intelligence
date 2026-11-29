// /api/eclipse/figures/<id>/exports — the figure in other file formats.
//
// GET:  this figure's exports, newest first (the page checks this while one is being made).
// POST: make one. Send (JSON) { format: 'stl' | 'usdz' | 'fbx' | 'obj', options? }, where options are
//       the print settings for 'stl' ({ heightMm, base, solid }; see features/eclipse/config.ts).
//       Answers straight away (202) with the export, status 'working' (or the one already made).

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listExports, startExport } from '@/features/eclipse/server/exports';
import { BLENDER_MISSING, findBlender } from '@/features/eclipse/server/blender';
import { findEclipseFormat } from '@/features/eclipse/config';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  return NextResponse.json(listExports(userId, id), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { format?: unknown; options?: unknown } | null;
  const format = findEclipseFormat(body?.format);
  if (!format) return NextResponse.json({ error: 'Pick a format.' }, { status: 400 });
  if (!findBlender()) return NextResponse.json({ error: BLENDER_MISSING }, { status: 503 });
  try {
    return NextResponse.json(startExport(userId, id, format.id, body?.options), { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
