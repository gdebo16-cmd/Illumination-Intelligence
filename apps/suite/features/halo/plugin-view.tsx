'use client';

// features/halo/plugin-view.tsx - how a saved animation shows up outside Halo (core/creators/views.tsx):
// it plays. The Lottie file is fetched when the preview comes into view, so a page of them stays light.

import { useEffect, useRef, useState } from 'react';
import type { AssetView, CreatorView } from '@/core/creators/views';
import LottiePreview from './components/LottiePreview';

function HaloPreview({ asset }: { asset: AssetView }) {
  const box = useRef<HTMLSpanElement>(null);
  const [animation, setAnimation] = useState<object | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let cancelled = false;
    const load = () => {
      fetch(`/api/halo/animations/${asset.id}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error('missing'))))
        .then((data: object) => {
          if (!cancelled) setAnimation(data);
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
    };
    // Wait until it is on screen (or nearly) before fetching and playing.
    const watcher = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      watcher.disconnect();
      load();
    }, { rootMargin: '200px' });
    watcher.observe(el);
    return () => {
      cancelled = true;
      watcher.disconnect();
    };
  }, [asset.id]);

  return (
    <span className="asset-preview-lottie" ref={box}>
      {animation ? <LottiePreview animation={animation} /> : <span className="asset-preview-note">{failed ? 'This animation could not be loaded' : 'Animation'}</span>}
    </span>
  );
}

export const haloView: CreatorView = {
  name: 'Halo',
  Preview: HaloPreview,
  // Halo's page cannot reopen a saved animation yet, so this goes to Halo itself.
  openUrl: () => '/halo',
};
