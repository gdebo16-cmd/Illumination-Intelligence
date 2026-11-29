'use client';

// features/eclipse/plugin-view.tsx - how a 3D figure shows up outside Eclipse (core/creators/views.tsx).
// A small one is the picture the figure was made from, marked "3D" (loading a 3D viewer for every
// tile would be heavy). Shown big, it is the turning figure itself, in the same viewer Eclipse uses.

import { createElement, useEffect } from 'react';
import type { AssetView, CreatorView } from '@/core/creators/views';

// The viewer is one script in public/vendor/ (docs/eclipse.md). It is added to the page once, the
// first time a figure is shown big.
const VIEWER = '/vendor/model-viewer-4.4.0.min.js';
function useViewer(wanted: boolean) {
  useEffect(() => {
    if (!wanted || document.querySelector(`script[src="${VIEWER}"]`)) return;
    const script = document.createElement('script');
    script.type = 'module';
    script.src = VIEWER;
    document.head.appendChild(script);
  }, [wanted]);
}

function EclipsePreview({ asset, large }: { asset: AssetView; large?: boolean }) {
  const turning = Boolean(large) && asset.status === 'done';
  useViewer(turning);
  if (asset.status === 'working') return <span className="asset-preview-note">Being made…</span>;
  const source = `/api/eclipse/figures/${asset.id}/source`;
  if (turning) {
    // <model-viewer> is the viewer's own tag, so it is made with createElement, not written as JSX.
    return createElement('model-viewer', {
      class: 'asset-preview-media',
      src: `/api/eclipse/figures/${asset.id}/model`,
      poster: source,
      'camera-controls': '',
      'auto-rotate': '',
      'touch-action': 'pan-y',
      alt: asset.title,
    });
  }
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="asset-preview-media" src={source} alt="" loading="lazy" />
      <span className="asset-preview-tag">{asset.status === 'failed' ? 'Failed' : '3D'}</span>
    </>
  );
}

export const eclipseView: CreatorView = {
  name: 'Eclipse',
  Preview: EclipsePreview,
  // Eclipse's page cannot open on a chosen figure yet, so this goes to Eclipse itself.
  openUrl: () => '/eclipse',
};
