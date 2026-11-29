// /api/umbra/push - turn iPhone / browser notifications for Umbra approvals on or off (features/umbra/server/push.ts).
//   GET                      -> { publicKey, devices }   what the browser needs to subscribe
//   POST { subscription }    -> save this device
//   POST { test: true }      -> send a test notification to your devices
//   DELETE { endpoint }      -> forget this device

import { NextResponse } from 'next/server';
import { getCurrentUserId, noProfile } from '@/core/db/user';
import { isPushEndpoint, pushPublicKey, pushSubCount, removePushSub, savePushSub, sendTestPush } from '@/features/umbra/server/push';

export async function GET() {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  return NextResponse.json({ publicKey: pushPublicKey(), devices: pushSubCount(userId) });
}

export async function POST(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }; test?: unknown };
  if (body.test === true) {
    const sent = await sendTestPush(userId);
    return NextResponse.json({ sent });
  }
  const sub = body.subscription;
  const p256dh = sub?.keys?.p256dh;
  const auth = sub?.keys?.auth;
  if (!isPushEndpoint(sub?.endpoint) || typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) {
    return NextResponse.json({ error: 'That doesn’t look like a push subscription.' }, { status: 400 });
  }
  savePushSub(userId, { endpoint: sub.endpoint, keys: { p256dh, auth } });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const userId = await getCurrentUserId();
  if (!userId) return noProfile();
  const body = (await req.json().catch(() => ({}))) as { endpoint?: unknown };
  if (typeof body.endpoint === 'string') removePushSub(userId, body.endpoint);
  return NextResponse.json({ ok: true });
}