// GET /api/cloud-spending — this month's cloud spending, for everyone in the house together, in
// two pots (core/models/cloud-budget.ts):
//   { month: '2026-11', resets: 'December 1', monthGone: 0.5,
//     pots: { chat:  { name: 'Cloud Fish', spentUsd: 3.42, limitUsd: 60, leftUsd: 56.58, onPace: true },
//             prism: { name: 'Prism’s cloud models', spentUsd: 0, limitUsd: 0, leftUsd: 0, onPace: false } },
//     recent: [{ pot, usd, what, at }, …] }
// PUT /api/cloud-spending with { pot: 'chat' | 'prism' | 'claude', limitUsd: 60 } — change one pot's monthly limit.

import { connection, NextResponse } from 'next/server';
import { getCurrentUserId } from '@/core/db/user';
import { isCloudPot, setMonthlyLimit, spendingSummary } from '@/core/models/cloud-budget';

const signedOut = () => NextResponse.json({ error: 'Please select a user profile first.' }, { status: 401 });

export async function GET() {
  await connection();
  if (!(await getCurrentUserId())) return signedOut();
  return NextResponse.json(spendingSummary());
}

export async function PUT(req: Request) {
  await connection();
  if (!(await getCurrentUserId())) return signedOut();
  const body = (await req.json().catch(() => null)) as { pot?: unknown; limitUsd?: unknown } | null;
  if (!isCloudPot(body?.pot)) return NextResponse.json({ error: 'Say which pot: "chat", "prism" or "claude".' }, { status: 400 });
  const limit = Number(body?.limitUsd);
  if (!Number.isFinite(limit) || limit < 0 || limit > 10_000) {
    return NextResponse.json({ error: 'Give the limit in dollars, from 0 to 10,000.' }, { status: 400 });
  }
  setMonthlyLimit(body.pot, limit);
  return NextResponse.json(spendingSummary());
}
