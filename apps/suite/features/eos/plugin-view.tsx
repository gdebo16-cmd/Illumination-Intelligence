'use client';

// features/eos/plugin-view.tsx - how a plan shows up outside Eos (core/creators/views.tsx): its
// regions drawn small, as boxes on the same 12 columns. The plan is fetched when the preview comes
// into view, so a page of them stays light.

import { useEffect, useRef, useState } from 'react';
import type { AssetView, CreatorView } from '@/core/creators/views';
import { pageRegions, type PlanData, type Region } from './config';

function EosPreview({ asset }: { asset: AssetView }) {
  const box = useRef<HTMLSpanElement>(null);
  const [regions, setRegions] = useState<Region[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let cancelled = false;
    const watcher = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      watcher.disconnect();
      fetch(`/api/eos/plans/${asset.id}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error('missing'))))
        .then((plan: { data: PlanData }) => {
          if (!cancelled) setRegions(pageRegions(plan.data, plan.data.pages[0])); // the first page stands for the plan
        })
        .catch(() => {
          if (!cancelled) setFailed(true);
        });
    }, { rootMargin: '200px' });
    watcher.observe(el);
    return () => {
      cancelled = true;
      watcher.disconnect();
    };
  }, [asset.id]);

  return (
    <span className="eos-mini" ref={box}>
      {regions?.length ? (
        <span className="eos-mini-grid">
          {regions.map((r) => (
            <span key={r.id} className={`is-${r.kind}`} style={{ gridColumn: `${r.x + 1} / span ${r.w}`, gridRow: `${r.y + 1} / span ${r.h}` }} />
          ))}
        </span>
      ) : (
        <span className="asset-preview-note">{failed ? 'This plan could not be loaded' : regions ? 'An empty plan' : 'Plan'}</span>
      )}
    </span>
  );
}

export const eosView: CreatorView = {
  name: 'Eos',
  Preview: EosPreview,
  openUrl: (asset) => `/eos?asset=${asset.id}`,
};
