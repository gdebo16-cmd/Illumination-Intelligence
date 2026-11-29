'use client';

// What Umbra does with a look made in a look maker (core/creators/look-maker.tsx): save the animation
// as a look (POST /api/umbra/looks) and carry on to the "create a Flicker" form for the side of Umbra
// you came from: everyday Flickers, or Coders. The maker itself is Halo's; the page puts it inside this.

import { useRouter } from 'next/navigation';
import { useMemo, type ReactNode } from 'react';
import { LookMakerHostContext, type LookMakerHost } from '@/core/creators/look-maker';
import { useUmbraMode } from './UmbraShell';

export default function FlickerLookHost({ children }: { children: ReactNode }) {
  const router = useRouter();
  // Which side of Umbra the look is for (the Helper/Coder switch): it decides where "Use this look" goes.
  const [mode] = useUmbraMode();
  const coder = mode === 'coder';

  const host = useMemo<LookMakerHost>(
    () => ({
      defaultName: coder ? 'Coder' : 'Flicker',
      back: { href: '/umbra', label: 'Back to Umbra' },
      save: async (animation, color) => {
        const res = await fetch('/api/umbra/looks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ animation, color }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Could not save the look.');
        router.push(`/umbra/new?${coder ? 'mode=coder&' : ''}look=${encodeURIComponent(data.look)}`);
      },
    }),
    [coder, router],
  );

  return <LookMakerHostContext.Provider value={host}>{children}</LookMakerHostContext.Provider>;
}
