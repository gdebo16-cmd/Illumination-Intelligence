// /api/eclipse/figures — your 3D figures.
//
// GET:  your figures, newest first (the page checks this every few seconds while one is being made).
// POST: make a new figure. Send a form (multipart/form-data) with EITHER
//         image:        a picture file (PNG, JPEG or WebP), OR
//         prismImageId: one of your Prism pictures
//       and optionally
//         quality:          'quick' | 'standard' | 'best' (features/eclipse/config.ts)
//         removeBackground: 'true' | 'false' (default true)
//         name:             what to call it
//       Answers straight away (status 202) with the figure, status 'working'.
//
// See features/eclipse/server/figures.ts for how it's made.

import { connection, NextResponse } from 'next/server';
import sharp from 'sharp';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { listFigures, startFigure } from '@/features/eclipse/server/figures';
import { getImage, readImageFile } from '@/features/prism/server/images';
import { findEclipseQuality } from '@/features/eclipse/config';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

// Bigger pictures don't make better figures (the recipe crops to 1024 px), they just upload slower.
const MAX_SIDE = 2048;
const MAX_UPLOAD_MB = 25;

export async function GET() {
  await connection();
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json(listFigures(userId), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad('Send the picture as a form.');
  }

  // Where the picture comes from: one of your Prism pictures, or a file you picked.
  let raw: Buffer | null = null;
  let name = String(form.get('name') ?? '').trim();
  let sourceImageId: string | null = null;
  const prismImageId = form.get('prismImageId');
  const file = form.get('image');

  if (typeof prismImageId === 'string' && prismImageId) {
    const image = getImage(userId, prismImageId);
    raw = image && readImageFile(userId, image.id);
    if (!image || !raw) return bad('That Prism picture wasn’t found.', 404);
    sourceImageId = image.id;
    if (!name) name = image.prompt;
  } else if (file instanceof File) {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return bad(`That picture is bigger than ${MAX_UPLOAD_MB} MB.`);
    raw = Buffer.from(await file.arrayBuffer());
    if (!name) name = file.name.replace(/\.[a-z0-9]+$/i, '');
  } else {
    return bad('Pick a picture first.');
  }

  // Turn whatever it is into a PNG of a sensible size (and the right way up, for phone photos).
  let png: Buffer;
  try {
    png = await sharp(raw).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  } catch {
    return bad('That file isn’t a picture Eclipse can read. Try a PNG or JPEG.');
  }

  const figure = startFigure(userId, {
    png,
    name: (name || 'Figure').slice(0, 80),
    sourceImageId,
    quality: findEclipseQuality(form.get('quality')).id,
    removeBackground: form.get('removeBackground') !== 'false',
  });
  return NextResponse.json(figure, { status: 202 });
}
