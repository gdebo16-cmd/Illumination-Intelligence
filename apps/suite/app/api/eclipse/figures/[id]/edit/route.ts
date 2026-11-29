// POST /api/eclipse/figures/<id>/edit — make an edited copy of a figure with Blender.
//
// Send (JSON): any of { turn, tipForward, simplify, textureSize, hue, saturation, brightness }
// (see EclipseEdits in features/eclipse/config.ts). Answers straight away (status 202) with the NEW figure,
// status 'working'; the original is kept. See startEditedFigure in features/eclipse/server/figures.ts.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { startEditedFigure } from '@/features/eclipse/server/figures';
import { BLENDER_MISSING, findBlender } from '@/features/eclipse/server/blender';
import { cleanEdits, hasEdits } from '@/features/eclipse/config';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const edits = await req.json().catch(() => null);
  if (!edits || !hasEdits(cleanEdits(edits))) return NextResponse.json({ error: 'Change something first.' }, { status: 400 });
  if (!findBlender()) return NextResponse.json({ error: BLENDER_MISSING }, { status: 503 });
  try {
    return NextResponse.json(startEditedFigure(userId, id, edits), { status: 202 });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}
