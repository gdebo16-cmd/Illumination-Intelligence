// POST /api/lora/projects/<id>/images — add pictures (multipart/form-data, field "images", one or
//                                       more files; .jpg .png .webp, up to 25 MB each, 60 per project).
// GET  /api/lora/projects/<id>/images?name=<file>&w=<pixels> — a picture, or a small copy of it.

import { NextResponse } from 'next/server';
import sharp from 'sharp';
import fs from 'node:fs';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { MAX_IMAGES, getProject, imagePath, listImages, safeImageName, saveImage } from '@/features/prism/server/lora/projects';
import { readJobFile } from '@/features/prism/server/lora/running';

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const project = getProject(id);
  if (!project) return bad('Project not found.', 404);
  if (readJobFile(id)?.status === 'running') return bad('A job is running for this project. Wait for it to finish before changing the pictures.', 409);

  let files: File[];
  try {
    files = (await req.formData()).getAll('images').filter((f): f is File => typeof f !== 'string');
  } catch {
    return bad('Send the pictures as a form (field “images”).');
  }
  if (!files.length) return bad('Choose at least one picture.');
  if (listImages(id).length + files.length > MAX_IMAGES) return bad(`A project holds at most ${MAX_IMAGES} pictures.`);

  const saved: string[] = [];
  const problems: string[] = [];
  for (const file of files) {
    try {
      saved.push(saveImage(id, file.name, Buffer.from(await file.arrayBuffer())));
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  return NextResponse.json({ saved, problems }, { status: saved.length ? 201 : 400 });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  const url = new URL(req.url);
  const name = safeImageName(url.searchParams.get('name'));
  if (!name || !getProject(id) || !fs.existsSync(imagePath(id, name))) return bad('Picture not found.', 404);

  const width = Math.min(1024, Math.max(0, Number(url.searchParams.get('w')) || 0));
  const body = width
    ? await sharp(imagePath(id, name)).rotate().resize({ width, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
    : fs.readFileSync(imagePath(id, name));
  return new NextResponse(new Uint8Array(body), {
    headers: { 'Content-Type': width ? 'image/jpeg' : 'image/' + (name.split('.').pop() === 'jpg' ? 'jpeg' : name.split('.').pop()), 'Cache-Control': 'private, max-age=60' },
  });
}