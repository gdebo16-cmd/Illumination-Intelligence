// /api/umbra/bots/<id>/coder - a Coder Flicker's settings and Checklist queue (features/umbra/server/coder-queue.ts).
//   GET                                              -> { testFirst, queue }
//   POST { testFirst: boolean }                      -> turn Test-first mode on or off
//   POST { action: 'start', checklist, workspace }   -> start working through a checklist, one item per run
//     A checklist like "docs/CHECKLIST.md T0 only" or "T1 only" runs exactly that item, then status is done (no follow-on).
//   POST { action: 'stop' }                          -> stop immediately: no new run after the current one (pending queue messages are dropped)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { getBot } from '@/features/umbra/server/bots';
import { drainQueue, enqueueChat } from '@/features/umbra/server/runs';
import { getQueue, setTestFirst, startQueue, stopQueue, testFirstOn } from '@/features/umbra/server/coder-queue';
import { resolveWorkspaceRoot } from '@/features/umbra/server/workspace-root';
import { CODER_ENGINE } from '@/features/umbra/config/umbra';
import { aiderBusy, startAiderQueue, stopAider } from '@/features/umbra/server/aider-engine';

async function coderBot(params: Promise<{ id: string }>) {
  const userId = await getCurrentUserId();
  if (!userId) return { error: noProfile() };
  const bot = getBot(userId, (await params).id);
  if (!bot) return { error: NextResponse.json({ error: 'Flicker not found.' }, { status: 404 }) };
  if (bot.mode !== 'coder') return { error: NextResponse.json({ error: 'Only Coder Flickers have these settings.' }, { status: 400 }) };
  return { userId, bot };
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const found = await coderBot(params);
  if ('error' in found) return found.error;
  return NextResponse.json({ testFirst: testFirstOn(found.bot.id), queue: getQueue(found.bot.id) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const found = await coderBot(params);
  if ('error' in found) return found.error;
  const { userId, bot } = found;
  const body = (await req.json().catch(() => ({}))) as { testFirst?: unknown; action?: unknown; checklist?: unknown; workspace?: unknown; maxItems?: unknown };
  if (typeof body.testFirst === 'boolean') setTestFirst(bot.id, body.testFirst);
  if (body.action === 'stop') {
    stopQueue(bot.id);
    stopAider(bot.id);
  }
  if (body.action === 'start') {
    const checklist = typeof body.checklist === 'string' ? body.checklist.trim().slice(0, 300) : '';
    if (!checklist) return NextResponse.json({ error: 'Say which checklist to work through.' }, { status: 400 });
    const given = typeof body.workspace === 'string' ? body.workspace.trim() : '';
    const workspace = given ? resolveWorkspaceRoot(given) : null;
    if (given && !workspace) return NextResponse.json({ error: 'That project folder doesn\u2019t exist.' }, { status: 400 });
    if (CODER_ENGINE === 'aider') {
      // Umbra plans, Aider builds, Umbra gates (features/umbra/server/aider-engine.ts). Needs a project folder.
      if (!workspace) return NextResponse.json({ error: 'Say which project folder to work in.' }, { status: 400 });
      if (aiderBusy(bot.id)) return NextResponse.json({ error: 'An Aider run is already going for this Flicker.' }, { status: 409 });
      startQueue(userId, bot.id, checklist, workspace, Number(body.maxItems) || undefined);
      const started = startAiderQueue(userId, bot.id, bot.name, checklist, workspace);
      if (!started.started) return NextResponse.json({ error: started.error }, { status: 409 });
    } else {
      const message = startQueue(userId, bot.id, checklist, workspace, Number(body.maxItems) || undefined);
      enqueueChat({ userId, bot, message, workspace: workspace ?? undefined });
      drainQueue(bot.id);
    }
  }
  return NextResponse.json({ testFirst: testFirstOn(bot.id), queue: getQueue(bot.id) });
}