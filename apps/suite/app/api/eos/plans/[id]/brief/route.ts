// GET /api/eos/plans/<id>/brief — the plan's build brief as a Markdown file (features/eos/brief.ts)

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { buildBrief } from '@/features/eos/brief';
import { getPlan } from '@/features/eos/server/plans';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Params) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const plan = getPlan(userId, (await params).id);
  if (!plan) return NextResponse.json({ error: 'That plan wasn’t found.' }, { status: 404 });

  // The file name: plain letters and numbers for older programs, the real name for newer ones.
  const plainName = plan.name.replace(/[^A-Za-z0-9 _-]/g, '').trim() || 'plan';
  return new NextResponse(buildBrief(plan.name, plan.data), {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${plainName} build brief.md"; filename*=UTF-8''${encodeURIComponent(`${plan.name} build brief`)}.md`,
      'Cache-Control': 'no-store',
    },
  });
}
