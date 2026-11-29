'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// /lumen used to be the Lumen chat app. Chat now lives with your primary Flicker in Umbra
// (features/umbra/server/primary.ts), so this address just sends you there: old links and home-screen
// icons keep working. With no primary picked yet it opens Umbra, where you choose one.
export default function LumenPage() {
  const router = useRouter();
  useEffect(() => {
    fetch('/api/umbra/primary', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { botId: null }))
      .then((data: { botId?: string | null }) => router.replace(data.botId ? `/umbra/${data.botId}` : '/umbra'))
      .catch(() => router.replace('/umbra'));
  }, [router]);
  return <main className="landing"><p className="landing-lead">Opening your chat…</p></main>;
}
