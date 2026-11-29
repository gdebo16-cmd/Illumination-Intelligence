// POST /api/prism/cutout — remove a picture's background.
//
// Send (JSON):  { imageId: "<one of your Prism pictures>" }
// Get back (status 202, right away): a picture job with status 'working'. When it's done there's
// a NEW picture: the same subject on a see-through background. The original is kept. The page
// checks GET /api/prism/jobs until then.
//
// See features/prism/server/cutout.ts for how it's done.

import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { cutoutImage, cutoutNeeds } from '@/features/prism/server/cutout';
import { startImageJob } from '@/features/prism/server/imageJobs';
import { getImage, readImageFile, saveImage } from '@/features/prism/server/images';
import { findPrismModel } from '@/features/prism/config/models';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();

  let body: { imageId?: unknown };
  try {
    body = await req.json();
  } catch {
    return bad('Send the request as JSON.');
  }

  // The picture to cut out: it has to be one of this profile's own.
  const original = typeof body.imageId === 'string' ? getImage(userId, body.imageId) : null;
  const file = original && readImageFile(userId, original.id);
  if (!original || !file) return bad('That picture wasn’t found.', 404);
  if (original.mode === 'cutout') return bad('That picture’s background is already removed.');

  const modelId = findPrismModel(original.model).id;
  const job = startImageJob(userId, {
    mode: 'cutout',
    prompt: original.prompt,
    model: modelId,
    modelName: 'Remove background',
    sourceId: original.id,
    needs: cutoutNeeds(),
    run: (worker) => cutoutImage(file, worker),
    // The cut-out is a new picture that remembers which one it came from, and keeps that
    // picture's prompt and settings. Measure it rather than assume it kept its size.
    save: async (result) => {
      const { width = original.width, height = original.height } = await sharp(result.image).metadata();
      return saveImage(
        userId,
        original.prompt,
        original.style,
        {
          image: result.image,
          seed: original.seed,
          width,
          height,
          seconds: result.seconds,
          model: modelId,
          expandedPrompt: original.expandedPrompt,
        },
        { sourceId: original.id, mode: 'cutout' },
      ).id;
    },
    label: 'Prism cutout error',
  });
  return NextResponse.json(job, { status: 202 });
}
