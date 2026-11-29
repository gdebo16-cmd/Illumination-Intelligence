// POST /api/lora/projects/<id>/job — start or stop a job.
//   { action: 'caption', recaption?, engine?: 'ollama' | 'qwen3vl', allowDownload? }   write captions (Ollama's vision model by
//                                                                 default; 'qwen3vl' is AI Toolkit's captioner and needs a download)
//   { action: 'train', rank?, steps?, allowDownload?: boolean }   train the LoRA
//   { action: 'cancel' }                                          stop what's running
//
// Refused (409, with `reasons`) while ComfyUI is busy or another job runs, and refused (409, with
// `reasons` listing the files) when training needs a download that allowDownload doesn't allow.
// Starting frees ComfyUI's graphics memory first. See features/prism/server/lora/jobs.ts.

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { LoraError, cancelJob, startJob } from '@/features/prism/server/lora/jobs';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const { id } = await params;
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Send JSON: { action }.' }, { status: 400 });
  }
  try {
    if (body.action === 'cancel') return NextResponse.json(cancelJob(id));
    if (body.action !== 'caption' && body.action !== 'train') throw new LoraError('action must be caption, train or cancel.');
    const state = await startJob(id, {
      kind: body.action,
      rank: Number(body.rank) || undefined,
      steps: Number(body.steps) || undefined,
      recaption: body.recaption === true,
      engine: body.engine === 'qwen3vl' ? 'qwen3vl' : 'ollama',
      allowDownload: body.allowDownload === true,
    });
    return NextResponse.json(state, { status: 202 });
  } catch (err) {
    if (err instanceof LoraError) return NextResponse.json({ error: err.message, reasons: err.reasons }, { status: err.status });
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}